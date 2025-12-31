# Neptune Auto-Scale Lambda

This Lambda function manages Neptune read replicas by adding or deleting instances in specific availability zones based on parameter values.

## Features

- ✅ Add read replicas to specific availability zones
- ✅ Delete read replicas from specific availability zones
- ✅ Triggered via SSM Parameter Store changes
- ✅ Environment-aware (dev, qa, prod)
- ✅ Comprehensive logging and error handling
- ✅ Automatic instance naming based on cluster patterns

## Parameter Format

The Lambda is controlled by updating an SSM parameter with values in the format:

```
ACTION:AZ
```

### Valid Actions
- `ADD` - Add a new read replica
- `DELETE` - Delete an existing read replica

### Valid Availability Zones
- `US_WEST_A` - Maps to `us-west-2a`
- `US_WEST_B` - Maps to `us-west-2b`
- `US_WEST_C` - Maps to `us-west-2c`

### Examples

**Add a replica in us-west-2a:**
```bash
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-dev" \
  --value "ADD:US_WEST_A" \
  --overwrite
```

**Delete a replica from us-west-2b:**
```bash
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-dev" \
  --value "DELETE:US_WEST_B" \
  --overwrite
```

## Architecture

```
SSM Parameter Change
    ↓
EventBridge Rule
    ↓
SNS Topic
    ↓
Lambda Function
    ↓
Neptune API (Create/Delete Instance)
```

## How It Works

### ADD Operation
1. Parses the parameter value to extract action and target AZ
2. Gets the active Neptune cluster for the environment
3. Retrieves existing read replicas
4. Generates next instance identifier based on naming pattern
5. Creates a new Neptune instance in the specified AZ
6. Tags the instance with metadata

### DELETE Operation
1. Parses the parameter value to extract action and target AZ
2. Gets the active Neptune cluster for the environment
3. Retrieves existing read replicas
4. Finds replicas in the target AZ
5. Validates at least 1 replica will remain after deletion
6. Deletes the newest replica in the target AZ (highest number)

## Instance Naming Patterns

The Lambda automatically follows environment-specific naming patterns:

- **Dev**: `engagedev01`, `engagedev02`, etc.
- **QA/PreDev**: `engagepredev01`, `engagepredev02`, etc.
- **Prod**: `{cluster-name}-reader-1`, `{cluster-name}-reader-2`, etc.

## Environment Variables

Required environment variables (configured via Terraform):

| Variable | Description | Example |
|----------|-------------|---------|
| `NODE_ENV` | Environment name | `dev`, `qa`, `prod` |
| `CLUSTER_IDENTIFIER_PREFIX` | Prefix to identify Neptune clusters | `engage-neptune` |
| `INSTANCE_CLASS` | DB instance class for new replicas | `db.r6g.large` |
| `AWS_REGION` | AWS region | `us-west-2` |
| `PREFIX` | Resource prefix | `mrad` |
| `SUFFIX` | Resource suffix (environment) | `dev`, `qa`, `prod` |

## IAM Permissions

The Lambda requires the following permissions:

```
rds:CreateDBInstance
rds:DeleteDBInstance
rds:DescribeDBClusters
rds:DescribeDBInstances
rds:AddTagsToResource
```

Plus standard Lambda permissions for CloudWatch Logs, VPC, etc.

## Deployment

### Using Terraform

```hcl
module "neptune_autoscale" {
  source = "git::https://your-repo/mrad-neptune-autoscale.git?ref=main"
  
  suffix   = "dev"
  prefix   = "mrad"
  node_env = "dev"
  tags     = var.tags
}
```

### Deploy Steps

1. **Initialize Terraform:**
```bash
terraform init
```

2. **Plan deployment:**
```bash
terraform plan
```

3. **Apply changes:**
```bash
terraform apply
```

## Testing

### Test ADD Operation

```bash
# Update parameter to add a replica
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-dev" \
  --value "ADD:US_WEST_A" \
  --overwrite

# Monitor Lambda logs
aws logs tail /aws/lambda/mrad-neptune-autoscale-dev --follow
```

### Test DELETE Operation

```bash
# Update parameter to delete a replica
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-dev" \
  --value "DELETE:US_WEST_B" \
  --overwrite

# Monitor Lambda logs
aws logs tail /aws/lambda/mrad-neptune-autoscale-dev --follow
```

### Direct Invocation (Testing)

```bash
# Test ADD
aws lambda invoke \
  --function-name mrad-neptune-autoscale-dev \
  --payload '{"parameterValue": "ADD:US_WEST_A"}' \
  response.json

# Test DELETE
aws lambda invoke \
  --function-name mrad-neptune-autoscale-dev \
  --payload '{"parameterValue": "DELETE:US_WEST_B"}' \
  response.json
```

## Error Handling

The Lambda includes comprehensive error handling:

- ✅ Invalid parameter format validation
- ✅ Invalid action/AZ validation
- ✅ Cluster not found handling
- ✅ Insufficient replicas for deletion
- ✅ Permission errors with helpful messages
- ✅ Neptune API errors with detailed logging

## Monitoring

### CloudWatch Logs

All Lambda executions are logged to:
```
/aws/lambda/mrad-neptune-autoscale-{environment}
```

### Log Output Includes
- Parameter value parsed
- Action and target AZ
- Cluster identification
- Instance creation/deletion details
- Success/failure status
- Detailed error messages

### Key Log Patterns

**Successful ADD:**
```
✅ Successfully created read replica: engagedev02
```

**Successful DELETE:**
```
✅ Successfully initiated deletion of read replica: engagedev02
```

**Error Example:**
```
❌ Error creating read replica: [error details]
```

## Safety Features

1. **Minimum Replica Count**: Cannot delete if only 1 replica exists
2. **AZ Validation**: Only accepts valid availability zones
3. **Action Validation**: Only accepts ADD or DELETE
4. **Environment Isolation**: Operates only on clusters matching environment
5. **Skip Final Snapshot**: Enabled for delete operations (replicas don't need snapshots)

## Troubleshooting

### Lambda doesn't trigger
- Check EventBridge rule is enabled
- Verify SNS topic subscription is active
- Check Lambda has SNS invoke permission

### Permission errors
- Verify IAM role has required RDS permissions
- Check VPC security groups allow Neptune access

### Wrong cluster targeted
- Verify `CLUSTER_IDENTIFIER_PREFIX` matches your clusters
- Check `NODE_ENV` is set correctly

### Instance not created/deleted
- Check CloudWatch logs for detailed error messages
- Verify Neptune cluster is in `available` state
- Ensure target AZ is valid for your region

## Integration with Graph-TFC Pipeline

To deploy this as part of your Graph-TFC infrastructure:

```hcl
module "neptune_autoscale" {
  source = "git::https://your-git-repo/mrad-neptune-autoscale.git?ref=main"
  
  suffix   = var.environment
  prefix   = "mrad"
  node_env = var.environment
  tags     = var.common_tags
}
```

## Support

For issues or questions:
- Check CloudWatch Logs: `/aws/lambda/mrad-neptune-autoscale-{env}`
- Review Neptune console for instance status
- Contact: neptune-devops@pge.com

