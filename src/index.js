/**
 * Neptune Auto-Scaling Lambda
 * 
 * This Lambda function automatically manages Neptune read replicas based on explicit parameter values.
 * It can ADD or DELETE read replicas in specific availability zones.
 * 
 * Parameter Format: "ACTION:AZ"
 * - ACTION: ADD or DELETE
 * - AZ: US_WEST_A, US_WEST_B, or US_WEST_C (maps to us-west-2a, us-west-2b, us-west-2c)
 * 
 * Examples:
 * - "ADD:US_WEST_A" - Adds a read replica in us-west-2a
 * - "DELETE:US_WEST_B" - Deletes a read replica from us-west-2b
 * 
 * Trigger: SNS from Parameter Store changes or direct invocation
 */

const { 
  NeptuneClient, 
  DescribeDBClustersCommand,
  DescribeDBInstancesCommand,
  CreateDBInstanceCommand,
  DeleteDBInstanceCommand
} = require('@aws-sdk/client-neptune');

// Validate required environment variables
const requiredEnvVars = ['NODE_ENV', 'CLUSTER_IDENTIFIER_PREFIX', 'INSTANCE_CLASS'];
const missingVars = requiredEnvVars.filter(varName => !process.env[varName]);

if (missingVars.length > 0) {
  throw new Error(`Missing required environment variables: ${missingVars.join(', ')}`);
}

// Environment variables
const AWS_REGION = process.env.AWS_REGION || 'us-west-2'; // Default region is acceptable
const CLUSTER_IDENTIFIER_PREFIX = process.env.CLUSTER_IDENTIFIER_PREFIX;
const INSTANCE_CLASS = process.env.INSTANCE_CLASS;
const ENVIRONMENT = process.env.NODE_ENV;
const SUFFIX = process.env.SUFFIX || ''; // Suffix can be optional
const PREFIX = process.env.PREFIX || 'mrad'; // Prefix has reasonable default

// Initialize Neptune client
const neptune = new NeptuneClient({ region: AWS_REGION });

/**
 * Parse parameter value to extract action and availability zone
 * Expected format: "ACTION:AZ" (e.g., "ADD:US_WEST_A" or "DELETE:US_WEST_B")
 */
function parseParameterValue(parameterValue) {
  if (!parameterValue || typeof parameterValue !== 'string') {
    throw new Error('Invalid parameter value format');
  }

  const parts = parameterValue.trim().split(':');
  
  if (parts.length !== 2) {
    throw new Error(`Invalid parameter value format: ${parameterValue}. Expected format: "ACTION:AZ" (e.g., "ADD:US_WEST_A")`);
  }

  const action = parts[0].toUpperCase();
  const azShorthand = parts[1].toUpperCase();

  // Validate action
  if (action !== 'ADD' && action !== 'DELETE') {
    throw new Error(`Invalid action: ${action}. Must be either ADD or DELETE`);
  }

  // Map shorthand to full AZ name
  const azMap = {
    'US_WEST_A': 'us-west-2a',
    'US_WEST_B': 'us-west-2b',
    'US_WEST_C': 'us-west-2c',
    'US_WEST_2A': 'us-west-2a',
    'US_WEST_2B': 'us-west-2b',
    'US_WEST_2C': 'us-west-2c'
  };

  const availabilityZone = azMap[azShorthand];

  if (!availabilityZone) {
    throw new Error(`Invalid availability zone: ${azShorthand}. Valid values: US_WEST_A, US_WEST_B, US_WEST_C`);
  }

  return { action, availabilityZone };
}

/**
 * Main Lambda handler
 */
exports.handler = async (event) => {
  console.log('Neptune Auto-Scaling Lambda triggered');
  console.log('Event:', JSON.stringify(event, null, 2));

  try {
    // Parse parameter value to get action and AZ
    let parameterValue = 'ADD:US_WEST_A'; // default
    let triggerSource = 'direct';
    
    if (event.Records && event.Records[0] && event.Records[0].Sns) {
      const snsMessage = JSON.parse(event.Records[0].Sns.Message);
      console.log('SNS Message:', JSON.stringify(snsMessage, null, 2));
      
      // Extract parameter value from SNS message
      if (snsMessage.detail && snsMessage.detail.name) {
        parameterValue = snsMessage.detail.description || snsMessage.newValue || parameterValue;
      }
      triggerSource = 'parameter-store';
    } else if (event.parameterValue) {
      // Direct invocation with parameter value
      parameterValue = event.parameterValue;
    }

    console.log(`Parameter value: ${parameterValue}`);

    // Parse the parameter value: format is "ACTION:AZ" (e.g., "ADD:US_WEST_A" or "DELETE:US_WEST_B")
    const { action, availabilityZone } = parseParameterValue(parameterValue);
    console.log(`Parsed action: ${action}, Availability Zone: ${availabilityZone}`);

    // Get the active Neptune cluster
    const cluster = await getActiveNeptuneCluster();
    
    if (!cluster) {
      console.log('No active Neptune cluster found');
      return {
        statusCode: 200,
        body: JSON.stringify({ message: 'No active cluster found' })
      };
    }

    console.log(`Found active cluster: ${cluster.DBClusterIdentifier}`);

    // Get cluster instances
    const instances = await getClusterInstances(cluster.DBClusterIdentifier);
    
    // Count read-only replicas
    const readReplicas = instances.filter(instance => 
      instance.DBInstanceIdentifier !== cluster.DBClusterIdentifier &&
      !instance.DBInstanceIdentifier.includes('writer') &&
      (instance.DBInstanceIdentifier.includes('reader') || 
       instance.DBInstanceIdentifier.match(/dev\d+$/) ||
       instance.DBInstanceIdentifier.match(/predev\d+$/))
    );

    console.log(`Cluster: ${cluster.DBClusterIdentifier}`);
    console.log(`Total instances: ${instances.length}`);
    console.log(`Read replicas: ${readReplicas.length}`);
    console.log('Read replica instances:', readReplicas.map(r => r.DBInstanceIdentifier));

    // Execute the action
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

/**
 * Get the active Neptune cluster based on environment
 */
async function getActiveNeptuneCluster() {
  try {
    const command = new DescribeDBClustersCommand({});
    const response = await neptune.send(command);
    
    // Filter clusters by environment/prefix
    const clusters = response.DBClusters.filter(cluster => 
      cluster.DBClusterIdentifier.includes(CLUSTER_IDENTIFIER_PREFIX) &&
      cluster.Status === 'available'
    );

    if (clusters.length === 0) {
      return null;
    }

    // Return the first matching cluster (or implement logic to select specific env)
    if (ENVIRONMENT === 'dev') {
      return clusters.find(c => c.DBClusterIdentifier.includes('-dev')) || clusters[0];
    } else if (ENVIRONMENT === 'qa') {
      return clusters.find(c => c.DBClusterIdentifier.includes('-predev')) || clusters[0];
    } else if (ENVIRONMENT === 'prod') {
      return clusters.find(c => 
        !c.DBClusterIdentifier.includes('-dev') && 
        !c.DBClusterIdentifier.includes('-predev')
      ) || clusters[0];
    }

    return clusters[0];
  } catch (error) {
    console.error('Error getting Neptune clusters:', error);
    throw error;
  }
}

/**
 * Get all instances for a specific cluster
 */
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

/**
 * Add a new read replica to the cluster
 */
async function addReadReplica(cluster, existingReplicas, targetAZ) {
  try {
    console.log('Starting replica creation process...');
    console.log(`Cluster: ${cluster.DBClusterIdentifier}`);
    console.log(`Existing replicas: ${existingReplicas.length}`);
    console.log(`Target AZ: ${targetAZ}`);
    
    // Determine the next replica number
    const replicaNumbers = existingReplicas
      .map(r => {
        const match = r.DBInstanceIdentifier.match(/(\d+)$/);
        return match ? parseInt(match[1]) : 0;
      })
      .filter(n => n > 0);

    const nextNumber = replicaNumbers.length > 0 
      ? Math.max(...replicaNumbers) + 1 
      : existingReplicas.length + 1;

    // Generate instance identifier based on cluster naming pattern
    let newInstanceId;
    if (cluster.DBClusterIdentifier.includes('-dev')) {
      newInstanceId = `engagedev${String(nextNumber).padStart(2, '0')}`;
    } else if (cluster.DBClusterIdentifier.includes('-predev')) {
      newInstanceId = `engagepredev${String(nextNumber).padStart(2, '0')}`;
    } else {
      // Production - use reader pattern
      newInstanceId = `${cluster.DBClusterIdentifier}-reader-${nextNumber}`;
    }

    console.log(`Creating new read replica: ${newInstanceId}`);
    console.log(`Instance class: ${INSTANCE_CLASS}`);
    console.log(`Availability Zone: ${targetAZ}`);

    // Prepare CreateDBInstance command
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
    
    console.log(`✅ Successfully created read replica: ${newInstanceId}`);
    console.log('New instance details:', JSON.stringify({
      DBInstanceIdentifier: response.DBInstance.DBInstanceIdentifier,
      DBInstanceClass: response.DBInstance.DBInstanceClass,
      DBInstanceStatus: response.DBInstance.DBInstanceStatus,
      AvailabilityZone: response.DBInstance.AvailabilityZone,
      Engine: response.DBInstance.Engine
    }, null, 2));

    return response.DBInstance;
  } catch (error) {
    console.error('❌ Error creating read replica:', error);
    console.error('Error name:', error.name);
    console.error('Error message:', error.message);
    console.error('Error code:', error.$metadata?.httpStatusCode);
    
    // Log specific permission errors
    if (error.name === 'AccessDeniedException' || error.message?.includes('not authorized')) {
      console.error('PERMISSION ERROR: Lambda does not have permission to create Neptune instances');
      console.error('Required permission: rds:CreateDBInstance');
    }
    
    throw error;
  }
}

/**
 * Delete a read replica from the cluster in the specified availability zone
 */
async function deleteReadReplica(cluster, existingReplicas, targetAZ) {
  try {
    console.log('Starting replica deletion process...');
    console.log(`Cluster: ${cluster.DBClusterIdentifier}`);
    console.log(`Existing replicas: ${existingReplicas.length}`);
    console.log(`Target AZ: ${targetAZ}`);
    
    // Find replicas in the target AZ
    const replicasInTargetAZ = existingReplicas.filter(r => r.AvailabilityZone === targetAZ);
    
    if (replicasInTargetAZ.length === 0) {
      throw new Error(`No read replicas found in availability zone: ${targetAZ}`);
    }

    console.log(`Found ${replicasInTargetAZ.length} replica(s) in ${targetAZ}:`, 
      replicasInTargetAZ.map(r => r.DBInstanceIdentifier));

    // Check if we have at least 2 replicas total before deleting
    if (existingReplicas.length <= 1) {
      throw new Error(`Cannot delete replica: cluster only has ${existingReplicas.length} read replica(s). Minimum of 1 required.`);
    }

    // Select the replica to delete (prefer newest one - highest number)
    const replicaToDelete = replicasInTargetAZ.sort((a, b) => {
      const numA = parseInt(a.DBInstanceIdentifier.match(/(\d+)$/)?.[1] || '0');
      const numB = parseInt(b.DBInstanceIdentifier.match(/(\d+)$/)?.[1] || '0');
      return numB - numA; // Sort descending
    })[0];

    const instanceId = replicaToDelete.DBInstanceIdentifier;
    console.log(`Deleting read replica: ${instanceId} from AZ: ${targetAZ}`);

    // Prepare DeleteDBInstance command
    const deleteParams = {
      DBInstanceIdentifier: instanceId,
      SkipFinalSnapshot: true // For read replicas, snapshots are not required
    };

    console.log('DeleteDBInstance parameters:', JSON.stringify(deleteParams, null, 2));

    const deleteCommand = new DeleteDBInstanceCommand(deleteParams);
    
    console.log('Sending DeleteDBInstance command to Neptune...');
    const response = await neptune.send(deleteCommand);
    
    console.log(`✅ Successfully initiated deletion of read replica: ${instanceId}`);
    console.log('Deleted instance details:', JSON.stringify({
      DBInstanceIdentifier: response.DBInstance.DBInstanceIdentifier,
      DBInstanceStatus: response.DBInstance.DBInstanceStatus,
      AvailabilityZone: response.DBInstance.AvailabilityZone,
      Engine: response.DBInstance.Engine
    }, null, 2));

    return response.DBInstance;
  } catch (error) {
    console.error('❌ Error deleting read replica:', error);
    console.error('Error name:', error.name);
    console.error('Error message:', error.message);
    console.error('Error code:', error.$metadata?.httpStatusCode);
    
    // Log specific permission errors
    if (error.name === 'AccessDeniedException' || error.message?.includes('not authorized')) {
      console.error('PERMISSION ERROR: Lambda does not have permission to delete Neptune instances');
      console.error('Required permission: rds:DeleteDBInstance');
    }
    
    throw error;
  }
}

