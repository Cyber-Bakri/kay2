const { parseParameterValue, addReadReplica, deleteReadReplica, deleteCluster, stopCluster } = require('../../../src/lib/scale');
const { 
  NeptuneClient, 
  CreateDBInstanceCommand, 
  DeleteDBInstanceCommand,
  DeleteDBClusterCommand,
  StopDBClusterCommand
} = require('@aws-sdk/client-neptune');
const { mockClient } = require('aws-sdk-client-mock');
const { logger } = require('../../../src/lib/logger');

jest.mock('../../../src/lib/logger');

const neptuneMock = mockClient(NeptuneClient);

describe('parseParameterValue', () => {
  beforeEach(() => {
    process.env.AWS_REGION = 'us-west-2';
  });

  it('should parse cluster name, ADD_NODE action with short AZ notation', () => {
    const result = parseParameterValue('engage-neptune-predev:ADD_NODE:a');
    expect(result).toEqual({ 
      clusterName: 'engage-neptune-predev',
      action: 'ADD_NODE',
      target: 'REPLICA',
      availabilityZone: 'us-west-2a' 
    });
  });

  it('should parse cluster name, DELETE_NODE action with full AZ notation', () => {
    const result = parseParameterValue('engage-neptune-dev:DELETE_NODE:us-west-2b');
    expect(result).toEqual({ 
      clusterName: 'engage-neptune-dev',
      action: 'DELETE_NODE',
      target: 'REPLICA',
      availabilityZone: 'us-west-2b' 
    });
  });

  it('should parse DELETE_CLUSTER action with CONFIRM', () => {
    const result = parseParameterValue('engage-neptune-dev:DELETE_CLUSTER:CONFIRM');
    expect(result).toEqual({ 
      clusterName: 'engage-neptune-dev',
      action: 'DELETE_CLUSTER',
      target: 'CLUSTER',
      confirmation: 'CONFIRM'
    });
  });

  it('should parse STOP_CLUSTER action with CONFIRM', () => {
    const result = parseParameterValue('engage-neptune-qa:STOP_CLUSTER:CONFIRM');
    expect(result).toEqual({ 
      clusterName: 'engage-neptune-qa',
      action: 'STOP_CLUSTER',
      target: 'CLUSTER',
      confirmation: 'CONFIRM'
    });
  });

  it('should throw error for DELETE_CLUSTER without CONFIRM', () => {
    expect(() => parseParameterValue('engage-neptune-dev:DELETE_CLUSTER:YES'))
      .toThrow('DELETE_CLUSTER requires explicit confirmation');
  });

  it('should throw error for STOP_CLUSTER without CONFIRM', () => {
    expect(() => parseParameterValue('engage-neptune-dev:STOP_CLUSTER:OK'))
      .toThrow('STOP_CLUSTER requires explicit confirmation');
  });

  it('should throw error for invalid format (missing cluster name)', () => {
    expect(() => parseParameterValue('ADD_NODE:a')).toThrow('Invalid parameter value format');
  });

  it('should throw error for empty cluster name', () => {
    expect(() => parseParameterValue(':ADD_NODE:a')).toThrow('Cluster name cannot be empty');
  });

  it('should throw error for invalid action', () => {
    expect(() => parseParameterValue('engage-neptune-dev:SCALE:a')).toThrow('Invalid action: SCALE');
  });

  it('should throw error for invalid AZ format', () => {
    expect(() => parseParameterValue('engage-neptune-dev:ADD_NODE:us-west-a'))
      .toThrow('Invalid availability zone format');
  });

  it('should throw error for random AZ value', () => {
    expect(() => parseParameterValue('engage-neptune-dev:ADD_NODE:xyz'))
      .toThrow('Invalid availability zone format');
  });

  it('should accept valid short AZ notation (a, b, c)', () => {
    const resultA = parseParameterValue('engage-neptune-dev:ADD_NODE:a');
    expect(resultA.availabilityZone).toBe('us-west-2a');
    
    const resultB = parseParameterValue('engage-neptune-dev:ADD_NODE:b');
    expect(resultB.availabilityZone).toBe('us-west-2b');
    
    const resultC = parseParameterValue('engage-neptune-dev:ADD_NODE:c');
    expect(resultC.availabilityZone).toBe('us-west-2c');
  });

  it('should accept valid full AZ notation', () => {
    const result1 = parseParameterValue('engage-neptune-dev:ADD_NODE:us-west-2a');
    expect(result1.availabilityZone).toBe('us-west-2a');
    
    const result2 = parseParameterValue('engage-neptune-dev:ADD_NODE:us-east-1b');
    expect(result2.availabilityZone).toBe('us-east-1b');
    
    const result3 = parseParameterValue('engage-neptune-dev:ADD_NODE:eu-west-1c');
    expect(result3.availabilityZone).toBe('eu-west-1c');
  });
});

describe('addReadReplica', () => {
  beforeEach(() => {
    neptuneMock.reset();
    process.env.NODE_ENV = 'dev';
    process.env.PREFIX = 'engage';
    process.env.SUFFIX = 'dev';
  });

  it('should successfully create a read replica', async () => {
    const mockCluster = { DBClusterIdentifier: 'engage-neptune-dev' };
    const existingReplicas = [
      { DBInstanceIdentifier: 'engagedev01', AvailabilityZone: 'us-west-2a' },
    ];
    const targetAZ = 'us-west-2b';

    neptuneMock.on(CreateDBInstanceCommand).resolves({
      DBInstance: {
        DBInstanceIdentifier: 'engagedev02',
        DBInstanceClass: 'db.r6g.large',
        DBInstanceStatus: 'creating',
        AvailabilityZone: targetAZ,
        Engine: 'neptune',
      },
    });

    const result = await addReadReplica(mockCluster, existingReplicas, targetAZ);

    expect(result.DBInstanceIdentifier).toBe('engagedev02');
    expect(neptuneMock.commandCalls(CreateDBInstanceCommand).length).toBe(1);
  });

  it('should throw error if creation fails', async () => {
    const mockCluster = { DBClusterIdentifier: 'engage-neptune-dev' };
    const existingReplicas = [];
    const targetAZ = 'us-west-2a';

    neptuneMock.on(CreateDBInstanceCommand).rejects(new Error('Creation failed'));

    await expect(addReadReplica(mockCluster, existingReplicas, targetAZ))
      .rejects.toThrow('Creation failed');
  });
});

describe('deleteReadReplica', () => {
  beforeEach(() => {
    neptuneMock.reset();
  });

  it('should successfully delete a read replica', async () => {
    const mockCluster = { DBClusterIdentifier: 'engage-neptune-dev' };
    const existingReplicas = [
      { DBInstanceIdentifier: 'engagedev01', AvailabilityZone: 'us-west-2a' },
      { DBInstanceIdentifier: 'engagedev02', AvailabilityZone: 'us-west-2b' },
    ];
    const targetAZ = 'us-west-2b';

    neptuneMock.on(DeleteDBInstanceCommand).resolves({
      DBInstance: {
        DBInstanceIdentifier: 'engagedev02',
        DBInstanceStatus: 'deleting',
        AvailabilityZone: targetAZ,
        Engine: 'neptune',
      },
    });

    const result = await deleteReadReplica(mockCluster, existingReplicas, targetAZ);

    expect(result.DBInstanceIdentifier).toBe('engagedev02');
    expect(neptuneMock.commandCalls(DeleteDBInstanceCommand).length).toBe(1);
  });

  it('should throw error if no replicas in target AZ', async () => {
    const mockCluster = { DBClusterIdentifier: 'engage-neptune-dev' };
    const existingReplicas = [
      { DBInstanceIdentifier: 'engagedev01', AvailabilityZone: 'us-west-2a' },
    ];
    const targetAZ = 'us-west-2b';

    await expect(deleteReadReplica(mockCluster, existingReplicas, targetAZ))
      .rejects.toThrow('No read replicas found in availability zone: us-west-2b');
  });

  it('should throw error if only one replica exists', async () => {
    const mockCluster = { DBClusterIdentifier: 'engage-neptune-dev' };
    const existingReplicas = [
      { DBInstanceIdentifier: 'engagedev01', AvailabilityZone: 'us-west-2a' },
    ];
    const targetAZ = 'us-west-2a';

    await expect(deleteReadReplica(mockCluster, existingReplicas, targetAZ))
      .rejects.toThrow('Cannot delete replica: cluster only has 1 read replica(s)');
  });
});

describe('deleteCluster', () => {
  beforeEach(() => {
    neptuneMock.reset();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should successfully delete all instances and cluster', async () => {
    const mockCluster = { 
      DBClusterIdentifier: 'engage-neptune-dev',
      Status: 'available'
    };
    const instances = [
      { DBInstanceIdentifier: 'engagedev01', DBInstanceStatus: 'available' },
      { DBInstanceIdentifier: 'engagedev02', DBInstanceStatus: 'available' },
    ];

    neptuneMock.on(DeleteDBInstanceCommand).resolves({
      DBInstance: {
        DBInstanceIdentifier: 'engagedev01',
        DBInstanceStatus: 'deleting',
      },
    });

    neptuneMock.on(DeleteDBClusterCommand).resolves({
      DBCluster: {
        DBClusterIdentifier: 'engage-neptune-dev',
        Status: 'deleting',
      },
    });

    const promise = deleteCluster(mockCluster, instances);
    jest.advanceTimersByTime(5000);
    const result = await promise;

    expect(result.DBClusterIdentifier).toBe('engage-neptune-dev');
    expect(neptuneMock.commandCalls(DeleteDBInstanceCommand).length).toBe(2);
    expect(neptuneMock.commandCalls(DeleteDBClusterCommand).length).toBe(1);
  });

  it('should throw error if instance deletion fails', async () => {
    const mockCluster = { DBClusterIdentifier: 'engage-neptune-dev' };
    const instances = [
      { DBInstanceIdentifier: 'engagedev01', DBInstanceStatus: 'available' },
    ];

    neptuneMock.on(DeleteDBInstanceCommand).rejects(new Error('Instance deletion failed'));

    await expect(deleteCluster(mockCluster, instances))
      .rejects.toThrow('Instance deletion failed');
  });
});

describe('stopCluster', () => {
  beforeEach(() => {
    neptuneMock.reset();
  });

  it('should successfully stop a cluster', async () => {
    const mockCluster = { 
      DBClusterIdentifier: 'engage-neptune-dev',
      Status: 'available'
    };

    neptuneMock.on(StopDBClusterCommand).resolves({
      DBCluster: {
        DBClusterIdentifier: 'engage-neptune-dev',
        Status: 'stopping',
      },
    });

    const result = await stopCluster(mockCluster);

    expect(result.DBClusterIdentifier).toBe('engage-neptune-dev');
    expect(neptuneMock.commandCalls(StopDBClusterCommand).length).toBe(1);
  });

  it('should return message if cluster is already stopped', async () => {
    const mockCluster = { 
      DBClusterIdentifier: 'engage-neptune-dev',
      Status: 'stopped'
    };

    const result = await stopCluster(mockCluster);

    expect(result.message).toBe('Cluster is already stopped');
    expect(neptuneMock.commandCalls(StopDBClusterCommand).length).toBe(0);
  });

  it('should return message if cluster is already stopping', async () => {
    const mockCluster = { 
      DBClusterIdentifier: 'engage-neptune-dev',
      Status: 'stopping'
    };

    const result = await stopCluster(mockCluster);

    expect(result.message).toBe('Cluster is already stopping');
    expect(neptuneMock.commandCalls(StopDBClusterCommand).length).toBe(0);
  });

  it('should throw error if stop operation fails', async () => {
    const mockCluster = { 
      DBClusterIdentifier: 'engage-neptune-dev',
      Status: 'available'
    };

    neptuneMock.on(StopDBClusterCommand).rejects(new Error('Stop operation failed'));

    await expect(stopCluster(mockCluster))
      .rejects.toThrow('Stop operation failed');
  });
});