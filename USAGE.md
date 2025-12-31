# Neptune Auto-Scale Lambda - Quick Usage Guide

## Parameter Format

The Lambda is controlled by setting SSM parameter values in this format:

```
ACTION:AVAILABILITY_ZONE
```

## Valid Values

### Actions
- `ADD` - Add a new read replica
- `DELETE` - Delete an existing read replica

### Availability Zones
- `US_WEST_A` - us-west-2a
- `US_WEST_B` - us-west-2b  
- `US_WEST_C` - us-west-2c

## Examples

### Add a replica to us-west-2a
```bash
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-dev" \
  --value "ADD:US_WEST_A" \
  --overwrite
```

### Add a replica to us-west-2b
```bash
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-dev" \
  --value "ADD:US_WEST_B" \
  --overwrite
```

### Delete a replica from us-west-2a
```bash
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-dev" \
  --value "DELETE:US_WEST_A" \
  --overwrite
```

### Delete a replica from us-west-2c
```bash
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-dev" \
  --value "DELETE:US_WEST_C" \
  --overwrite
```

## Parameter Names by Environment

- **Dev**: `/mrad/neptune-autoscale/trigger-dev`
- **QA**: `/mrad/neptune-autoscale/trigger-qa`
- **Prod**: `/mrad/neptune-autoscale/trigger-prod`

## What Happens

### When you ADD
1. Lambda finds the Neptune cluster for your environment
2. Creates a new read replica in the specified availability zone
3. Names it automatically (e.g., `engagedev02` for dev environment)
4. Tags it with metadata (environment, created date, etc.)

### When you DELETE
1. Lambda finds the Neptune cluster for your environment
2. Looks for replicas in the specified availability zone
3. Deletes the newest replica in that AZ (highest number)
4. **Safety**: Won't delete if only 1 replica exists

## Monitoring

Check CloudWatch Logs to see what happened:

```bash
# For dev environment
aws logs tail /aws/lambda/mrad-neptune-autoscale-dev --follow

# For qa environment
aws logs tail /aws/lambda/mrad-neptune-autoscale-qa --follow

# For prod environment
aws logs tail /aws/lambda/mrad-neptune-autoscale-prod --follow
```

## Success Messages

**ADD success:**
```
✅ Successfully created read replica: engagedev02
```

**DELETE success:**
```
✅ Successfully initiated deletion of read replica: engagedev02
```

## Common Scenarios

### Scenario 1: Scale up in us-west-2a
```bash
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-prod" \
  --value "ADD:US_WEST_A" \
  --overwrite
```

### Scenario 2: Scale down from us-west-2b
```bash
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-prod" \
  --value "DELETE:US_WEST_B" \
  --overwrite
```

### Scenario 3: Distribute across multiple AZs
```bash
# Add to AZ A
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-prod" \
  --value "ADD:US_WEST_A" \
  --overwrite

# Wait for completion, then add to AZ B
aws ssm put-parameter \
  --name "/mrad/neptune-autoscale/trigger-prod" \
  --value "ADD:US_WEST_B" \
  --overwrite
```

## Troubleshooting

### Parameter not triggering Lambda
1. Check EventBridge rule is enabled in AWS Console
2. Verify the parameter name matches exactly
3. Ensure you used `--overwrite` flag

### Invalid format error
Make sure format is exactly: `ACTION:AZ` with no spaces
- ✅ Good: `ADD:US_WEST_A`
- ❌ Bad: `ADD: US_WEST_A` (has space)
- ❌ Bad: `add:us_west_a` (wrong case - will auto-convert but better to use correct case)

### Can't delete replica
- Ensure at least 2 replicas exist (won't delete last one)
- Verify replica exists in the specified AZ

## Support

For issues, check:
1. CloudWatch Logs (see commands above)
2. Neptune Console for instance status
3. Contact: neptune-devops@pge.com

