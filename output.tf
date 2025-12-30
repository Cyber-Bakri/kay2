output "lambda_arn" {
  description = "The ARN of the Neptune Auto-Scale Lambda function"
  value       = module.neptune_autoscale_lambda.lambda_arn
}

output "lambda_name" {
  description = "The name of the Neptune Auto-Scale Lambda function"
  value       = local.lambda_name
}

output "sns_topic_arn" {
  description = "The ARN of the SNS topic for Parameter Store events"
  value       = aws_sns_topic.neptune_parameter_topic.arn
}

output "parameter_name" {
  description = "The SSM Parameter name to trigger the Lambda"
  value       = aws_ssm_parameter.neptune_autoscale_trigger.name
}

output "eventbridge_rule_arn" {
  description = "The ARN of the EventBridge rule monitoring Parameter Store changes"
  value       = aws_cloudwatch_event_rule.parameter_change.arn
}

output "lambda_role_arn" {
  description = "The ARN of the IAM role used by the Lambda function"
  value       = aws_iam_role.lambda_role.arn
}

output "s3_bucket_name" {
  description = "The name of the S3 bucket containing the Lambda code"
  value       = module.lambda_bucket.id
}

