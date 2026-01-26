const { logger } = require('./lib/logger');
const { getNeptuneClusterByName, getClusterInstances, getReadReplicas } = require('./lib/neptune');
const { parseParameterValue, addReadReplica, deleteReadReplica, deleteCluster, stopCluster } = require('./lib/scale');
const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');

// eslint-disable-next-line
module.exports.handler = async (event, context, callback) => {
  logger.info({ event: '[handler]' }, 'LAMBDA START');
  logger.debug({ event: '[handler]', eventDetails: event }, 'Event received');

  try {
    
    let parameterValue = 'idle';
    let triggerSource = 'direct';
    
    // Handle EventBridge Parameter Store Change event
    if (event.source === 'aws.ssm' && event['detail-type'] === 'Parameter Store Change') {
      logger.info({ event: '[handler]' }, 'EventBridge Parameter Store Change detected');
      
      if (event.detail && event.detail.name) {
        const paramName = event.detail.name;
        const operation = event.detail.operation;
        
        logger.info({ event: '[handler]', paramName, operation }, 'Parameter change details');
        
        try {
          const ssmClient = new SSMClient();
          const getParamCommand = new GetParameterCommand({ Name: paramName });
          const paramResponse = await ssmClient.send(getParamCommand);
          parameterValue = paramResponse.Parameter.Value;
          logger.info({ event: '[handler]', parameterValue }, 'Retrieved parameter value from SSM');
        } catch (ssmError) {
          logger.error({ event: '[handler]', error: ssmError.toString() }, 'Error fetching parameter from SSM');
          logger.warn({ event: '[handler]' }, 'Using idle value due to SSM fetch failure');
        }
      }
      triggerSource = 'parameter-store-eventbridge';
    } else if (event.parameterValue) {
      // Direct invocation with parameter value
      parameterValue = event.parameterValue;
      triggerSource = 'direct';
    }

    logger.info({ event: '[handler]', triggerSource, parameterValue }, 'Trigger source and parameter value');

    // Check if parameter value is idle or empty
    if (!parameterValue || parameterValue.toLowerCase() === 'idle' || parameterValue.trim() === '') {
      logger.info({ event: '[handler]' }, 'Parameter value is idle. No action taken.');
      return {
        statusCode: 200,
        body: { message: 'Parameter value is idle. No action taken.', parameterValue } 
      };
    }

    // Parse the parameter value
    const parsed = parseParameterValue(parameterValue);
    const { clusterName, action, target } = parsed;
    
    logger.info({ 
      event: '[handler]', 
      clusterName, 
      action, 
      target,
      parsed 
    }, 'Parsed parameter value');

    // Get the specific Neptune cluster by name
    const cluster = await getNeptuneClusterByName(clusterName);
    
    if (!cluster) {
      logger.warn({ event: '[handler]', clusterName }, 'Cluster not found or not available');
      return {
        statusCode: 404, 
        body: { message: `Cluster '${clusterName}' not found or not available` } 
      };
    }

    logger.info({ event: '[handler]', clusterId: cluster.DBClusterIdentifier }, 'Found cluster');

    // Handle cluster-level operations
    if (target === 'CLUSTER') {
      if (action === 'DELETE_CLUSTER') {
        logger.warn({ 
          event: '[handler]', 
          action, 
          cluster: cluster.DBClusterIdentifier 
        }, '⚠️  CLUSTER DELETION REQUESTED - PROCEEDING WITH CAUTION');
        
        // Get all instances for deletion
        const instances = await getClusterInstances(cluster.DBClusterIdentifier);
        
        logger.warn({ 
          event: '[handler]', 
          instanceCount: instances.length,
          instances: instances.map(i => i.DBInstanceIdentifier)
        }, 'Instances to be deleted');
        
        await deleteCluster(cluster, instances);
        
        logger.warn({ event: '[handler]' }, '🔴 Lambda END - CLUSTER DELETION INITIATED');
        return {
          statusCode: 200,
          body: { 
            message: 'Cluster deletion initiated successfully',
            cluster: cluster.DBClusterIdentifier,
            action,
            instancesDeleted: instances.length
          }
        };
      } else if (action === 'STOP_CLUSTER') {
        logger.info({ 
          event: '[handler]', 
          action, 
          cluster: cluster.DBClusterIdentifier 
        }, 'CLUSTER STOP REQUESTED');
        
        await stopCluster(cluster);
        
        logger.info({ event: '[handler]' }, 'Lambda END - CLUSTER STOP completed');
        return {
          statusCode: 200,
          body: { 
            message: 'Cluster stopped successfully',
            cluster: cluster.DBClusterIdentifier,
            action
          }
        };
      }
    }

    // Handle replica-level operations (existing logic)
    const instances = await getClusterInstances(cluster.DBClusterIdentifier);
    const readReplicas = getReadReplicas(instances, cluster.DBClusterIdentifier);
    
    logger.info({ 
      event: '[handler]', 
      totalInstances: instances.length,
      readReplicaCount: readReplicas.length
    }, 'Cluster instance summary');

    const availabilityZone = parsed.availabilityZone;

    // Perform the action
    if (action === 'ADD_NODE') {
      logger.info({ event: '[handler]', action, availabilityZone }, 'Adding read replica');
      await addReadReplica(cluster, readReplicas, availabilityZone);
      
      logger.info({ event: '[handler]' }, 'Lambda END - ADD_NODE completed');
      return {
        statusCode: 200,
        body: { 
          message: 'Successfully added read replica',
          cluster: cluster.DBClusterIdentifier,
          action,
          availabilityZone
        }
      };
    } else if (action === 'DELETE_NODE') {
      logger.info({ event: '[handler]', action, availabilityZone }, 'Deleting read replica');
      await deleteReadReplica(cluster, readReplicas, availabilityZone);
      
      logger.info({ event: '[handler]' }, 'Lambda END - DELETE_NODE completed');
      return {
        statusCode: 200,
        body: { 
          message: 'Successfully deleted read replica',
          cluster: cluster.DBClusterIdentifier,
          action,
          availabilityZone
        }
      };
    } else {
      logger.error({ event: '[handler]', action }, 'Unknown action');
      return {
        statusCode: 400,
        body: { 
          error: `Invalid action: ${action}. Must be ADD_NODE, DELETE_NODE, DELETE_CLUSTER, or STOP_CLUSTER`,
          parameterValue
        }
      };
    }

  } catch (error) {
    logger.error({ event: '[handler]', error: error.toString(), stack: error.stack }, error.message);
    
    return {
      statusCode: 500,
      body: { 
        error: error.message,
        stack: error.stack 
      }
    };
  }
};
