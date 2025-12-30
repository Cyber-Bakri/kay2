/**
 * Neptune Auto-Scaling Lambda
 * 
 * This Lambda function automatically adds read-only replicas to Neptune clusters
 * when there is only one read-only node. It is triggered via SNS from Parameter Store changes.
 * 
 * Logic:
 * 1. Get the active Neptune cluster
 * 2. Check if there is exactly one read-only node
 * 3. If so, add one more read-only node to the cluster
 */

const { 
  NeptuneClient, 
  DescribeDBClustersCommand,
  DescribeDBInstancesCommand,
  CreateDBInstanceCommand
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
 * Main Lambda handler
 */
exports.handler = async (event) => {
  console.log('Neptune Auto-Scaling Lambda triggered');
  console.log('Event:', JSON.stringify(event, null, 2));

  try {
    // Parse SNS message if triggered via SNS
    let triggerSource = 'direct';
    if (event.Records && event.Records[0] && event.Records[0].Sns) {
      const snsMessage = JSON.parse(event.Records[0].Sns.Message);
      console.log('SNS Message:', JSON.stringify(snsMessage, null, 2));
      triggerSource = 'parameter-store';
    }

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

    // Check if we need to add a replica
    if (readReplicas.length === 1) {
      console.log('Only 1 read replica found, adding another one...');
      await addReadReplica(cluster, readReplicas);
      
      return {
        statusCode: 200,
        body: JSON.stringify({ 
          message: 'Successfully added read replica',
          cluster: cluster.DBClusterIdentifier
        })
      };
    } else {
      console.log(`Read replica count (${readReplicas.length}) is acceptable, no action needed`);
      
      return {
        statusCode: 200,
        body: JSON.stringify({ 
          message: 'No action needed',
          cluster: cluster.DBClusterIdentifier,
          readReplicaCount: readReplicas.length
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
async function addReadReplica(cluster, existingReplicas) {
  try {
    console.log('Starting replica creation process...');
    console.log(`Cluster: ${cluster.DBClusterIdentifier}`);
    console.log(`Existing replicas: ${existingReplicas.length}`);
    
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

    // Get availability zones from existing instances
    const availabilityZones = existingReplicas.map(r => r.AvailabilityZone);
    console.log(`Existing AZs: ${availabilityZones.join(', ')}`);
    
    // Try to distribute across different AZs
    const allAZs = ['us-west-2a', 'us-west-2b', 'us-west-2c'];
    const unusedAZs = allAZs.filter(az => !availabilityZones.includes(az));
    const targetAZ = unusedAZs.length > 0 ? unusedAZs[0] : availabilityZones[0];
    console.log(`Target AZ: ${targetAZ}`);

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
        { Key: 'Cluster', Value: cluster.DBClusterIdentifier }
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

