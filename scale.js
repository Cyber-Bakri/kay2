const { logger } = require('./logger');
const {
  NeptuneClient,
  CreateDBInstanceCommand,
  DeleteDBInstanceCommand,
  DeleteDBClusterCommand,
  StopDBClusterCommand,
} = require('@aws-sdk/client-neptune');

/**
 * Parse parameter value in multiple formats:
 * - "CLUSTER_NAME:ADD_NODE:AZ" or "CLUSTER_NAME:DELETE_NODE:AZ" for read replicas
 * - "CLUSTER_NAME:DELETE_CLUSTER:CONFIRM" for cluster deletion
 * - "CLUSTER_NAME:STOP_CLUSTER:CONFIRM" for stopping cluster
 * @param {string} parameterValue - The parameter value to parse
 * @returns {Object} - Object with clusterName, action, target, and availabilityZone/confirmation
 */
function parseParameterValue(parameterValue) {
  if (!parameterValue || typeof parameterValue !== 'string') {
    logger.error({ event: '[parseParameterValue]', parameterValue }, 
      '❌ Invalid parameter value format. Expected a non-empty string.');
    logger.error({ event: '[parseParameterValue]' }, 
      '💡 CORRECT FORMAT: "CLUSTER_NAME:ACTION:TARGET"');
    logger.error({ event: '[parseParameterValue]' }, 
      '📝 Examples:');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:ADD_NODE:a"');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:DELETE_NODE:us-west-2b"');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:DELETE_CLUSTER:CONFIRM"');
    throw new Error('Invalid parameter value format');
  }

  const parts = parameterValue.trim().split(':');
  
  if (parts.length !== 3) {
    logger.error({ event: '[parseParameterValue]', parameterValue, partCount: parts.length }, 
      `❌ Invalid parameter format. Expected 3 parts separated by colons, got ${parts.length}`);
    logger.error({ event: '[parseParameterValue]' }, 
      '💡 CORRECT FORMAT: "CLUSTER_NAME:ACTION:TARGET"');
    logger.error({ event: '[parseParameterValue]' }, 
      '📝 Valid actions:');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - ADD_NODE (add a read replica node)');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - DELETE_NODE (delete a read replica node)');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - DELETE_CLUSTER (delete entire cluster - requires CONFIRM)');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - STOP_CLUSTER (stop cluster - requires CONFIRM)');
    logger.error({ event: '[parseParameterValue]' }, 
      '📝 Examples:');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:ADD_NODE:a"');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:DELETE_NODE:us-west-2b"');
    throw new Error(`Invalid parameter value format: ${parameterValue}. Expected format: "CLUSTER_NAME:ACTION:TARGET" (e.g., "engage-neptune-dev:ADD_NODE:a" or "engage-neptune-dev:DELETE_CLUSTER:CONFIRM")`);
  }

  const clusterName = parts[0].trim();
  const action = parts[1].toUpperCase();
  let thirdPart = parts[2].trim();

  if (!clusterName) {
    logger.error({ event: '[parseParameterValue]', parameterValue }, 
      '❌ Cluster name cannot be empty');
    logger.error({ event: '[parseParameterValue]' }, 
      '💡 CORRECT FORMAT: "CLUSTER_NAME:ACTION:TARGET"');
    logger.error({ event: '[parseParameterValue]' }, 
      '📝 Example: "engage-neptune-dev:ADD_NODE:a"');
    throw new Error('Cluster name cannot be empty');
  }

  // Handle cluster-level operations
  if (action === 'DELETE_CLUSTER' || action === 'STOP_CLUSTER') {
    if (thirdPart.toUpperCase() !== 'CONFIRM') {
      logger.error({ event: '[parseParameterValue]', action, providedConfirmation: thirdPart }, 
        `❌ ${action} requires explicit confirmation keyword`);
      logger.error({ event: '[parseParameterValue]' }, 
        `💡 CORRECT FORMAT: "${clusterName}:${action}:CONFIRM"`);
      logger.error({ event: '[parseParameterValue]' }, 
        `⚠️  You provided: "${clusterName}:${action}:${thirdPart}" (incorrect)`);
      throw new Error(`${action} requires explicit confirmation. Use format: "${clusterName}:${action}:CONFIRM"`);
    }
    return { 
      clusterName, 
      action, 
      target: 'CLUSTER',
      confirmation: thirdPart.toUpperCase()
    };
  }

  // Handle replica-level operations (existing logic)
  if (action !== 'ADD_NODE' && action !== 'DELETE_NODE') {
    logger.error({ event: '[parseParameterValue]', action, parameterValue }, 
      `❌ Invalid action: "${action}"`);
    logger.error({ event: '[parseParameterValue]' }, 
      '💡 VALID ACTIONS:');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - ADD_NODE (add a read replica node)');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - DELETE_NODE (delete a read replica node)');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - DELETE_CLUSTER (delete entire cluster - requires CONFIRM)');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - STOP_CLUSTER (stop cluster - requires CONFIRM)');
    logger.error({ event: '[parseParameterValue]' }, 
      '📝 Examples:');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:ADD_NODE:a"');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:DELETE_NODE:us-west-2b"');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:DELETE_CLUSTER:CONFIRM"');
    throw new Error(`Invalid action: ${action}. Must be either ADD_NODE, DELETE_NODE, DELETE_CLUSTER, or STOP_CLUSTER`);
  }

  const awsRegion = process.env.AWS_REGION || 'us-west-2';
  let availabilityZone;

  // Validate AZ format
  if (thirdPart.match(/^[a-z]$/i)) {
    // Short notation (a, b, c)
    availabilityZone = `${awsRegion}${thirdPart.toLowerCase()}`;
    logger.info({ event: '[parseParameterValue]', azInput: thirdPart, availabilityZone, awsRegion }, 
      '✅ Parsed short AZ notation');
  } else if (thirdPart.match(/^[a-z]{2}-[a-z]+-\d+[a-z]$/i)) {
    // Full AZ notation (us-west-2a, us-east-1b, etc.)
    availabilityZone = thirdPart.toLowerCase();
    logger.info({ event: '[parseParameterValue]', azInput: thirdPart, availabilityZone }, 
      '✅ Parsed full AZ notation');
  } else {
    // Invalid AZ format
    logger.error({ event: '[parseParameterValue]', azInput: thirdPart, awsRegion }, 
      `❌ Invalid availability zone format: "${thirdPart}"`);
    logger.error({ event: '[parseParameterValue]' }, 
      '💡 VALID AZ FORMATS:');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - Short notation: "a", "b", "c" (expands to current region)');
    logger.error({ event: '[parseParameterValue]' }, 
      `   - Current region: ${awsRegion}`);
    logger.error({ event: '[parseParameterValue]' }, 
      `   - Example short: "a" → "${awsRegion}a"`);
    logger.error({ event: '[parseParameterValue]' }, 
      '   - Full notation: "us-west-2a", "us-east-1b", "eu-west-1c"');
    logger.error({ event: '[parseParameterValue]' }, 
      '📝 Examples:');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:ADD_NODE:a"');
    logger.error({ event: '[parseParameterValue]' }, 
      '   - "engage-neptune-dev:ADD_NODE:us-west-2b"');
    logger.error({ event: '[parseParameterValue]' }, 
      `⚠️  You provided: "${thirdPart}" (incorrect)`);
    throw new Error(`Invalid availability zone format: "${thirdPart}". Use short notation (a, b, c) or full notation (us-west-2a, us-east-1b, etc.)`);
  }

  return { 
    clusterName, 
    action, 
    target: 'REPLICA',
    availabilityZone 
  };
}

/**
 * Add a read replica to the specified availability zone
 * @param {Object} cluster - The Neptune cluster object
 * @param {Array} existingReplicas - Array of existing read replicas
 * @param {string} targetAZ - Target availability zone
 * @returns {Promise<Object>} - The created instance
 */
async function addReadReplica(cluster, existingReplicas, targetAZ) {
  const neptuneClient = new NeptuneClient();
  const environment = process.env.NODE_ENV;
  const prefix = process.env.PREFIX || 'engage';
  const suffix = process.env.SUFFIX || environment;
  const instanceClass = process.env.INSTANCE_CLASS || 'db.r6g.large';
  
  try {
    logger.info({ 
      event: '[addReadReplica]', 
      cluster: cluster.DBClusterIdentifier, 
      existingReplicaCount: existingReplicas.length,
      targetAZ 
    }, 'Starting replica creation');
    
    const replicasInTargetAZ = existingReplicas.filter(r => 
      r.AvailabilityZone && r.AvailabilityZone.toLowerCase() === targetAZ.toLowerCase()
    );
    
    if (replicasInTargetAZ.length > 0) {
      logger.warn({ 
        event: '[addReadReplica]', 
        count: replicasInTargetAZ.length,
        replicas: replicasInTargetAZ.map(r => r.DBInstanceIdentifier)
      }, `Replica(s) already exist in ${targetAZ}, proceeding anyway`);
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

    const newInstanceId = `${prefix}${suffix}${String(nextNumber).padStart(2, '0')}`;
    
    logger.info({ event: '[addReadReplica]', newInstanceId, pattern: `${prefix}${suffix}XX` }, 'Generated instance ID');

    const createParams = {
      DBInstanceIdentifier: newInstanceId,
      DBInstanceClass: instanceClass,
      Engine: 'neptune',
      DBClusterIdentifier: cluster.DBClusterIdentifier,
      AvailabilityZone: targetAZ,
      PubliclyAccessible: false,
      Tags: [
        { Key: 'Environment', Value: environment },
        { Key: 'ManagedBy', Value: 'Neptune-Scale-Lambda' },
        { Key: 'CreatedAt', Value: new Date().toISOString() },
        { Key: 'Cluster', Value: cluster.DBClusterIdentifier },
        { Key: 'AvailabilityZone', Value: targetAZ }
      ]
    };

    logger.info({ event: '[addReadReplica]', createParams }, 'CreateDBInstance parameters');

    const createCommand = new CreateDBInstanceCommand(createParams);
    const response = await neptuneClient.send(createCommand);
    
    logger.info({ 
      event: '[addReadReplica]', 
      instanceId: response.DBInstance.DBInstanceIdentifier,
      status: response.DBInstance.DBInstanceStatus,
      az: response.DBInstance.AvailabilityZone
    }, 'Successfully created read replica');

    return response.DBInstance;
  } catch (error) {
    logger.error({ 
      event: '[addReadReplica]', 
      error: error.toString(),
      errorName: error.name,
      httpStatusCode: error.$metadata?.httpStatusCode
    }, error.message);
    
    if (error.name === 'AccessDeniedException' || error.message?.includes('not authorized')) {
      logger.error({ event: '[addReadReplica]' }, 'PERMISSION ERROR: Lambda does not have rds:CreateDBInstance permission');
    }
    
    throw error;
  }
}

/**
 * Delete a read replica from the specified availability zone
 * @param {Object} cluster - The Neptune cluster object
 * @param {Array} existingReplicas - Array of existing read replicas
 * @param {string} targetAZ - Target availability zone
 * @returns {Promise<Object>} - The deleted instance
 */
async function deleteReadReplica(cluster, existingReplicas, targetAZ) {
  const neptuneClient = new NeptuneClient();
  
  try {
    logger.info({ 
      event: '[deleteReadReplica]', 
      cluster: cluster.DBClusterIdentifier,
      existingReplicaCount: existingReplicas.length,
      targetAZ
    }, 'Starting replica deletion');
    
    const replicasInTargetAZ = existingReplicas.filter(r => r.AvailabilityZone === targetAZ);
    
    if (replicasInTargetAZ.length === 0) {
      throw new Error(`No read replicas found in availability zone: ${targetAZ}`);
    }

    logger.info({ 
      event: '[deleteReadReplica]', 
      count: replicasInTargetAZ.length,
      replicas: replicasInTargetAZ.map(r => r.DBInstanceIdentifier)
    }, `Found replica(s) in ${targetAZ}`);

    if (existingReplicas.length <= 1) {
      throw new Error(`Cannot delete replica: cluster only has ${existingReplicas.length} read replica(s). Minimum of 1 required.`);
    }

    const replicaToDelete = replicasInTargetAZ.sort((a, b) => {
      const numA = parseInt(a.DBInstanceIdentifier.match(/(\d+)$/)?.[1] || '0');
      const numB = parseInt(b.DBInstanceIdentifier.match(/(\d+)$/)?.[1] || '0');
      return numB - numA;
    })[0];

    const instanceId = replicaToDelete.DBInstanceIdentifier;
    logger.info({ event: '[deleteReadReplica]', instanceId, az: targetAZ }, 'Deleting read replica');

    const deleteParams = {
      DBInstanceIdentifier: instanceId,
      SkipFinalSnapshot: true
    };

    logger.info({ event: '[deleteReadReplica]', deleteParams }, 'DeleteDBInstance parameters');

    const deleteCommand = new DeleteDBInstanceCommand(deleteParams);
    const response = await neptuneClient.send(deleteCommand);
    
    logger.info({ 
      event: '[deleteReadReplica]', 
      instanceId: response.DBInstance.DBInstanceIdentifier,
      status: response.DBInstance.DBInstanceStatus,
      az: response.DBInstance.AvailabilityZone
    }, 'Successfully initiated deletion of read replica');

    return response.DBInstance;
  } catch (error) {
    logger.error({ 
      event: '[deleteReadReplica]', 
      error: error.toString(),
      errorName: error.name,
      httpStatusCode: error.$metadata?.httpStatusCode
    }, error.message);
    
    if (error.name === 'AccessDeniedException' || error.message?.includes('not authorized')) {
      logger.error({ event: '[deleteReadReplica]' }, 'PERMISSION ERROR: Lambda does not have rds:DeleteDBInstance permission');
    }
    
    throw error;
  }
}

/**
 * Delete an entire Neptune cluster (including all instances)
 * @param {Object} cluster - The Neptune cluster object
 * @param {Array} instances - Array of all cluster instances
 * @returns {Promise<Object>} - The deletion response
 */
async function deleteCluster(cluster, instances) {
  const neptuneClient = new NeptuneClient();
  const clusterIdentifier = cluster.DBClusterIdentifier;
  
  try {
    logger.warn({ 
      event: '[deleteCluster]', 
      cluster: clusterIdentifier,
      instanceCount: instances.length
    }, 'STARTING CLUSTER DELETION - THIS IS DESTRUCTIVE');
    
    // Step 1: Delete all instances in the cluster first
    logger.info({ event: '[deleteCluster]', step: '1/2' }, 'Deleting all cluster instances');
    
    for (const instance of instances) {
      const instanceId = instance.DBInstanceIdentifier;
      
      logger.info({ 
        event: '[deleteCluster]', 
        instanceId,
        status: instance.DBInstanceStatus 
      }, 'Deleting instance');
      
      try {
        const deleteInstanceCommand = new DeleteDBInstanceCommand({
          DBInstanceIdentifier: instanceId,
          SkipFinalSnapshot: true
        });
        await neptuneClient.send(deleteInstanceCommand);
        
        logger.info({ event: '[deleteCluster]', instanceId }, 'Instance deletion initiated');
      } catch (error) {
        logger.error({ 
          event: '[deleteCluster]', 
          instanceId,
          error: error.toString() 
        }, 'Failed to delete instance');
        throw error;
      }
    }
    
    // Step 2: Wait a moment for instances to start deleting
    logger.info({ event: '[deleteCluster]', step: '2/2' }, 'Waiting before cluster deletion');
    await new Promise(resolve => setTimeout(resolve, 5000));
    
    // Step 3: Delete the cluster itself
    logger.info({ event: '[deleteCluster]', cluster: clusterIdentifier }, 'Deleting cluster');
    
    const deleteClusterParams = {
      DBClusterIdentifier: clusterIdentifier,
      SkipFinalSnapshot: true,
      FinalDBSnapshotIdentifier: undefined
    };
    
    const deleteClusterCommand = new DeleteDBClusterCommand(deleteClusterParams);
    const response = await neptuneClient.send(deleteClusterCommand);
    
    logger.warn({ 
      event: '[deleteCluster]', 
      cluster: response.DBCluster.DBClusterIdentifier,
      status: response.DBCluster.Status
    }, 'CLUSTER DELETION INITIATED SUCCESSFULLY');
    
    return response.DBCluster;
  } catch (error) {
    logger.error({ 
      event: '[deleteCluster]', 
      error: error.toString(),
      errorName: error.name,
      httpStatusCode: error.$metadata?.httpStatusCode
    }, error.message);
    
    if (error.name === 'AccessDeniedException' || error.message?.includes('not authorized')) {
      logger.error({ event: '[deleteCluster]' }, 'PERMISSION ERROR: Lambda does not have rds:DeleteDBCluster permission');
    }
    
    throw error;
  }
}

/**
 * Stop a Neptune cluster
 * @param {Object} cluster - The Neptune cluster object
 * @returns {Promise<Object>} - The stop response
 */
async function stopCluster(cluster) {
  const neptuneClient = new NeptuneClient();
  const clusterIdentifier = cluster.DBClusterIdentifier;
  
  try {
    logger.info({ 
      event: '[stopCluster]', 
      cluster: clusterIdentifier,
      currentStatus: cluster.Status
    }, 'Stopping Neptune cluster');
    
    // Check if cluster is already stopped or stopping
    if (cluster.Status === 'stopped') {
      logger.warn({ event: '[stopCluster]', cluster: clusterIdentifier }, 'Cluster is already stopped');
      return { message: 'Cluster is already stopped', cluster: cluster.DBClusterIdentifier };
    }
    
    if (cluster.Status === 'stopping') {
      logger.warn({ event: '[stopCluster]', cluster: clusterIdentifier }, 'Cluster is already stopping');
      return { message: 'Cluster is already stopping', cluster: cluster.DBClusterIdentifier };
    }
    
    const stopParams = {
      DBClusterIdentifier: clusterIdentifier
    };
    
    logger.info({ event: '[stopCluster]', stopParams }, 'StopDBCluster parameters');
    
    const stopCommand = new StopDBClusterCommand(stopParams);
    const response = await neptuneClient.send(stopCommand);
    
    logger.info({ 
      event: '[stopCluster]', 
      cluster: response.DBCluster.DBClusterIdentifier,
      status: response.DBCluster.Status
    }, 'Successfully stopped Neptune cluster');
    
    return response.DBCluster;
  } catch (error) {
    logger.error({ 
      event: '[stopCluster]', 
      error: error.toString(),
      errorName: error.name,
      httpStatusCode: error.$metadata?.httpStatusCode
    }, error.message);
    
    if (error.name === 'AccessDeniedException' || error.message?.includes('not authorized')) {
      logger.error({ event: '[stopCluster]' }, 'PERMISSION ERROR: Lambda does not have rds:StopDBCluster permission');
    }
    
    // Neptune doesn't support stop operation - catch this specific error
    if (error.message?.includes('stop') || error.message?.includes('not supported')) {
      logger.error({ event: '[stopCluster]' }, 'NEPTUNE LIMITATION: Stop operation may not be supported for Neptune clusters');
    }
    
    throw error;
  }
}

module.exports = {
  parseParameterValue,
  addReadReplica,
  deleteReadReplica,
  deleteCluster,
  stopCluster,
};

