const { 
  NeptuneClient, 
  DescribeDBClustersCommand,
  DescribeDBInstancesCommand,
  CreateDBInstanceCommand,
  DeleteDBInstanceCommand
} = require('@aws-sdk/client-neptune');

const { 
  SSMClient,
  GetParameterCommand
} = require('@aws-sdk/client-ssm');

const requiredEnvVars = ['NODE_ENV', 'CLUSTER_IDENTIFIER_PREFIX', 'INSTANCE_CLASS'];
const missingVars = requiredEnvVars.filter(varName => !process.env[varName]);

if (missingVars.length > 0) {
  throw new Error(`Missing required environment variables: ${missingVars.join(', ')}`);
}

const AWS_REGION = process.env.AWS_REGION || 'us-west-2';
const CLUSTER_IDENTIFIER_PREFIX = process.env.CLUSTER_IDENTIFIER_PREFIX;
const INSTANCE_CLASS = process.env.INSTANCE_CLASS;
const ENVIRONMENT = process.env.NODE_ENV;
const SUFFIX = process.env.SUFFIX || '';
const PREFIX = process.env.PREFIX || 'mrad';

const neptune = new NeptuneClient({ region: AWS_REGION });
const ssm = new SSMClient({ region: AWS_REGION });

function parseParameterValue(parameterValue) {
  if (!parameterValue || typeof parameterValue !== 'string') {
    throw new Error('Invalid parameter value format');
  }

  const parts = parameterValue.trim().split(':');
  
  if (parts.length !== 2) {
    throw new Error(`Invalid parameter value format: ${parameterValue}. Expected format: "ACTION:AZ" (e.g., "ADD:us-west-2a" or "ADD:a")`);
  }

  const action = parts[0].toUpperCase();
  let azInput = parts[1].trim();

  if (action !== 'ADD' && action !== 'DELETE') {
    throw new Error(`Invalid action: ${action}. Must be either ADD or DELETE`);
  }

  let availabilityZone;

  if (azInput.match(/^[a-z]$/i)) {
    availabilityZone = `${AWS_REGION}${azInput.toLowerCase()}`;
    console.log(`Parsed AZ: "${azInput}" -> "${availabilityZone}" (using AWS_REGION: ${AWS_REGION})`);
  } else {
    availabilityZone = azInput.toLowerCase();
    console.log(`Parsed AZ: "${azInput}" -> "${availabilityZone}" (using as-is)`);
  }

  return { action, availabilityZone };
}

exports.handler = async (event) => {
  console.log('Neptune Auto-Scaling Lambda triggered');
  console.log('Event:', JSON.stringify(event, null, 2));

  try {
    let parameterValue = 'ADD:a';
    let triggerSource = 'direct';
    
    if (event.source === 'aws.ssm' && event['detail-type'] === 'Parameter Store Change') {
      console.log('EventBridge Parameter Store Change event detected');
      
      if (event.detail && event.detail.name) {
        const paramName = event.detail.name;
        const operation = event.detail.operation;
        
        console.log(`Parameter: ${paramName}`);
        console.log(`Operation: ${operation}`);
        
        try {
          console.log(`Fetching parameter value from SSM: ${paramName}`);
          const getParamCommand = new GetParameterCommand({ Name: paramName });
          const paramResponse = await ssm.send(getParamCommand);
          parameterValue = paramResponse.Parameter.Value;
          console.log(`Retrieved parameter value: ${parameterValue}`);
        } catch (ssmError) {
          console.error('Error fetching parameter from SSM:', ssmError);
          console.log('Warning: Could not fetch parameter value. Using default.');
        }
      }
      triggerSource = 'parameter-store-eventbridge';
    } else if (event.parameterValue) {
      parameterValue = event.parameterValue;
      triggerSource = 'direct';
    }

    console.log(`Trigger source: ${triggerSource}`);
    console.log(`Parameter value: ${parameterValue}`);

    if (!parameterValue || parameterValue.toLowerCase() === 'idle' || parameterValue.trim() === '') {
      console.log('Parameter value is idle or empty. No action taken.');
      return {
        statusCode: 200,
        body: JSON.stringify({ 
          message: 'Parameter value is idle. No action taken.',
          parameterValue: parameterValue
        })
      };
    }

    const { action, availabilityZone } = parseParameterValue(parameterValue);
    console.log(`Parsed action: ${action}, Availability Zone: ${availabilityZone}`);

    const cluster = await getActiveNeptuneCluster();
    
    if (!cluster) {
      console.log('No active Neptune cluster found');
      return {
        statusCode: 200,
        body: JSON.stringify({ message: 'No active cluster found' })
      };
    }

    console.log(`Found active cluster: ${cluster.DBClusterIdentifier}`);

    const instances = await getClusterInstances(cluster.DBClusterIdentifier);
    
    const suffix = SUFFIX || ENVIRONMENT;
    const instancePattern = new RegExp(`^${PREFIX}${suffix}\\d+$`, 'i');
    
    const readReplicas = instances.filter(instance => 
      instance.DBInstanceIdentifier !== cluster.DBClusterIdentifier &&
      !instance.DBInstanceIdentifier.includes('writer') &&
      instancePattern.test(instance.DBInstanceIdentifier)
    );
    
    console.log(`Looking for instances matching pattern: ${PREFIX}${suffix}XX`);

    console.log(`Cluster: ${cluster.DBClusterIdentifier}`);
    console.log(`Total instances: ${instances.length}`);
    console.log(`Read replicas: ${readReplicas.length}`);
    console.log('Read replica instances:', readReplicas.map(r => r.DBInstanceIdentifier));

    if (action === 'ADD') {
      console.log(`Adding read replica to availability zone: ${availabilityZone}`);
      await addReadReplica(cluster, readReplicas, availabilityZone);
      
      return {
        statusCode: 200,
        body: JSON.stringify({ 
          message: 'Successfully added read replica',
          cluster: cluster.DBClusterIdentifier,
          action: action,
          availabilityZone: availabilityZone
        })
      };
    } else if (action === 'DELETE') {
      console.log(`Deleting read replica from availability zone: ${availabilityZone}`);
      await deleteReadReplica(cluster, readReplicas, availabilityZone);
      
      return {
        statusCode: 200,
        body: JSON.stringify({ 
          message: 'Successfully deleted read replica',
          cluster: cluster.DBClusterIdentifier,
          action: action,
          availabilityZone: availabilityZone
        })
      };
    } else {
      console.log(`Unknown action: ${action}`);
      return {
        statusCode: 400,
        body: JSON.stringify({ 
          error: `Invalid action: ${action}. Must be ADD or DELETE`,
          parameterValue: parameterValue
        })
      };
    }

  } catch (error) {
    console.error('Error in Lambda execution:', error);
    
    return {
      statusCode: 500,
      body: JSON.stringify({ 
        error: error.message,
        stack: error.stack 
      })
    };
  }
};

async function getActiveNeptuneCluster() {
  try {
    const command = new DescribeDBClustersCommand({});
    const response = await neptune.send(command);
    
    const clusters = response.DBClusters.filter(cluster => 
      cluster.DBClusterIdentifier.includes(CLUSTER_IDENTIFIER_PREFIX) &&
      cluster.Status === 'available'
    );

    if (clusters.length === 0) {
      return null;
    }

    const suffix = SUFFIX || ENVIRONMENT;
    const expectedClusterId = `${CLUSTER_IDENTIFIER_PREFIX}-${suffix}`;
    
    console.log(`Looking for cluster: ${expectedClusterId}`);
    
    const matchingCluster = clusters.find(c => 
      c.DBClusterIdentifier.toLowerCase() === expectedClusterId.toLowerCase()
    );
    
    if (matchingCluster) {
      console.log(`Found exact match: ${matchingCluster.DBClusterIdentifier}`);
      return matchingCluster;
    }
    
    console.log(`No exact match found, using first available: ${clusters[0].DBClusterIdentifier}`);
    return clusters[0];
  } catch (error) {
    console.error('Error getting Neptune clusters:', error);
    throw error;
  }
}

async function getClusterInstances(clusterIdentifier) {
  try {
    const command = new DescribeDBInstancesCommand({
      Filters: [
        {
          Name: 'db-cluster-id',
          Values: [clusterIdentifier]
        }
      ]
    });
    
    const response = await neptune.send(command);
    return response.DBInstances || [];
  } catch (error) {
    console.error('Error getting cluster instances:', error);
    throw error;
  }
}

async function addReadReplica(cluster, existingReplicas, targetAZ) {
  try {
    console.log('Starting replica creation process...');
    console.log(`Cluster: ${cluster.DBClusterIdentifier}`);
    console.log(`Existing replicas: ${existingReplicas.length}`);
    console.log(`Target AZ: ${targetAZ}`);
    
    const replicasInTargetAZ = existingReplicas.filter(r => 
      r.AvailabilityZone && r.AvailabilityZone.toLowerCase() === targetAZ.toLowerCase()
    );
    
    if (replicasInTargetAZ.length > 0) {
      console.log(`WARNING: ${replicasInTargetAZ.length} replica(s) already exist in ${targetAZ}:`);
      replicasInTargetAZ.forEach(r => {
        console.log(`  - ${r.DBInstanceIdentifier} (${r.DBInstanceStatus})`);
      });
      console.log('Proceeding with creation anyway...');
    }
    
    const replicaNumbers = existingReplicas
      .map(r => {
        const match = r.DBInstanceIdentifier.match(/(\d+)$/);
        return match ? parseInt(match[1]) : 0;
      })
      .filter(n => n > 0);

    const nextNumber = replicaNumbers.length > 0 
      ? Math.max(...replicaNumbers) + 1 
      : existingReplicas.length + 1;

    let newInstanceId;
    const suffix = SUFFIX || ENVIRONMENT;
    newInstanceId = `${PREFIX}${suffix}${String(nextNumber).padStart(2, '0')}`;
    
    console.log(`Generated instance ID using pattern: ${PREFIX}${suffix}XX -> ${newInstanceId}`);

    console.log(`Creating new read replica: ${newInstanceId}`);
    console.log(`Instance class: ${INSTANCE_CLASS}`);
    console.log(`Availability Zone: ${targetAZ}`);

    const createParams = {
      DBInstanceIdentifier: newInstanceId,
      DBInstanceClass: INSTANCE_CLASS,
      Engine: 'neptune',
      DBClusterIdentifier: cluster.DBClusterIdentifier,
      AvailabilityZone: targetAZ,
      PubliclyAccessible: false,
      Tags: [
        { Key: 'Environment', Value: ENVIRONMENT },
        { Key: 'ManagedBy', Value: 'Neptune-AutoScale-Lambda' },
        { Key: 'CreatedAt', Value: new Date().toISOString() },
        { Key: 'Cluster', Value: cluster.DBClusterIdentifier },
        { Key: 'AvailabilityZone', Value: targetAZ }
      ]
    };

    console.log('CreateDBInstance parameters:', JSON.stringify(createParams, null, 2));

    const createCommand = new CreateDBInstanceCommand(createParams);
    
    console.log('Sending CreateDBInstance command to Neptune...');
    const response = await neptune.send(createCommand);
    
    console.log(`Successfully created read replica: ${newInstanceId}`);
    console.log('New instance details:', JSON.stringify({
      DBInstanceIdentifier: response.DBInstance.DBInstanceIdentifier,
      DBInstanceClass: response.DBInstance.DBInstanceClass,
      DBInstanceStatus: response.DBInstance.DBInstanceStatus,
      AvailabilityZone: response.DBInstance.AvailabilityZone,
      Engine: response.DBInstance.Engine
    }, null, 2));

    return response.DBInstance;
  } catch (error) {
    console.error('Error creating read replica:', error);
    console.error('Error name:', error.name);
    console.error('Error message:', error.message);
    console.error('Error code:', error.$metadata?.httpStatusCode);
    
    if (error.name === 'AccessDeniedException' || error.message?.includes('not authorized')) {
      console.error('PERMISSION ERROR: Lambda does not have permission to create Neptune instances');
      console.error('Required permission: rds:CreateDBInstance');
    }
    
    throw error;
  }
}

async function deleteReadReplica(cluster, existingReplicas, targetAZ) {
  try {
    console.log('Starting replica deletion process...');
    console.log(`Cluster: ${cluster.DBClusterIdentifier}`);
    console.log(`Existing replicas: ${existingReplicas.length}`);
    console.log(`Target AZ: ${targetAZ}`);
    
    const replicasInTargetAZ = existingReplicas.filter(r => r.AvailabilityZone === targetAZ);
    
    if (replicasInTargetAZ.length === 0) {
      throw new Error(`No read replicas found in availability zone: ${targetAZ}`);
    }

    console.log(`Found ${replicasInTargetAZ.length} replica(s) in ${targetAZ}:`, 
      replicasInTargetAZ.map(r => r.DBInstanceIdentifier));

    if (existingReplicas.length <= 1) {
      throw new Error(`Cannot delete replica: cluster only has ${existingReplicas.length} read replica(s). Minimum of 1 required.`);
    }

    const replicaToDelete = replicasInTargetAZ.sort((a, b) => {
      const numA = parseInt(a.DBInstanceIdentifier.match(/(\d+)$/)?.[1] || '0');
      const numB = parseInt(b.DBInstanceIdentifier.match(/(\d+)$/)?.[1] || '0');
      return numB - numA;
    })[0];

    const instanceId = replicaToDelete.DBInstanceIdentifier;
    console.log(`Deleting read replica: ${instanceId} from AZ: ${targetAZ}`);

    const deleteParams = {
      DBInstanceIdentifier: instanceId,
      SkipFinalSnapshot: true
    };

    console.log('DeleteDBInstance parameters:', JSON.stringify(deleteParams, null, 2));

    const deleteCommand = new DeleteDBInstanceCommand(deleteParams);
    
    console.log('Sending DeleteDBInstance command to Neptune...');
    const response = await neptune.send(deleteCommand);
    
    console.log(`Successfully initiated deletion of read replica: ${instanceId}`);
    console.log('Deleted instance details:', JSON.stringify({
      DBInstanceIdentifier: response.DBInstance.DBInstanceIdentifier,
      DBInstanceStatus: response.DBInstance.DBInstanceStatus,
      AvailabilityZone: response.DBInstance.AvailabilityZone,
      Engine: response.DBInstance.Engine
    }, null, 2));

    return response.DBInstance;
  } catch (error) {
    console.error('Error deleting read replica:', error);
    console.error('Error name:', error.name);
    console.error('Error message:', error.message);
    console.error('Error code:', error.$metadata?.httpStatusCode);
    
    if (error.name === 'AccessDeniedException' || error.message?.includes('not authorized')) {
      console.error('PERMISSION ERROR: Lambda does not have permission to delete Neptune instances');
      console.error('Required permission: rds:DeleteDBInstance');
    }
    
    throw error;
  }
}
