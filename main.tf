module "neptune_autoscale_lambda" {
  source  = "app.terraform.io/pgetech/lambda/aws//modules/lambda_s3_bucket"
  version = "0.1.1"

  function_name = local.lambda_name
  description   = "Automatically scale Neptune read replicas when only one exists"
  memory_size   = "256"
  timeout       = "900"
  runtime       = "nodejs20.x"
  handler       = "src/index.handler"
  tags          = var.tags

  vpc_config_security_group_ids = [data.aws_security_group.lambda_sg.id]
  vpc_config_subnet_ids         = [data.aws_subnet.mrad1.id, data.aws_subnet.mrad2.id, data.aws_subnet.mrad3.id]
  role                          = aws_iam_role.lambda_role.arn

  # Lambda is pulled from an S3 bucket:
  s3_bucket = local.s3_bucket
  s3_key    = aws_s3_object.lambda_zip.key

  # Environment variables
  environment_variables = {
    "kms_key_arn" : null,
    "variables" : {
      LOG_LEVEL                   = local.account_num == "990878119577" ? "DEBUG" : "INFO"
      NODE_ENV                    = local.node_env
      SUFFIX                      = local.suffix
      PREFIX                      = local.prefix
      SHORT_NAME                  = local.short_name
      CLUSTER_IDENTIFIER_PREFIX   = "engage-neptune"
      INSTANCE_CLASS              = "db.r6g.large"
      AWS_LAMBDA_EXEC_WRAPPER     = "/opt/otel-handler"
      OTEL_TRACES_SAMPLER         = "always_on"
      OTEL_SERVICE_NAME           = local.lambda_name
      SUMO_OTLP_HTTP_ENDPOINT_URL = local.sumologic_endpoint
      OTEL_RESOURCE_ATTRIBUTES    = "application=${local.short_name},deployment.environment=${local.suffix},cloud.account.id=${local.account_num}"
    }
  }

  layers = [
    local.sumo_layer_arn,
    data.aws_lambda_layer_version.cloud_utilities.arn
  ]
}

module "lambda_logs" {
  source  = "app.terraform.io/pgetech/cloudwatch/aws//modules/log-group"
  version = "0.1.2"

  name = "/aws/lambda/${local.lambda_name}"
  tags = var.tags
}

module "neptune_autoscale_sumo" {
  source  = "app.terraform.io/pgetech/mrad-sumo/aws"
  version = "0.0.11"

  http_source_name = "sumo-${local.lambda_name}"
  aws_account      = local.envname
  aws_role         = "MRAD_Ops"
  tags             = var.tags
  filter_pattern   = ""
  log_group_name   = module.lambda_logs.cloudwatch_log_group_name

  # disambiguator below needs to be unique per-account, therefore include the Lambda short name
  disambiguator                    = local.lambda_name
  TFC_CONFIGURATION_VERSION_GIT_BRANCH = var.git_branch
}

# SSM Parameter for triggering Neptune auto-scale
resource "aws_ssm_parameter" "neptune_autoscale_trigger" {
  name        = "/mrad/neptune-autoscale/trigger-${var.suffix}"
  description = "Parameter to trigger Neptune auto-scaling Lambda. Format: 'ACTION:AZ' (e.g., 'ADD:US_WEST_A' or 'DELETE:US_WEST_B')"
  type        = "String"
  value       = "idle"
  
  tags = merge(var.tags, {
    Purpose = "Neptune Auto-Scale Trigger"
  })

  lifecycle {
    ignore_changes = [value]
  }
}

# SNS Topic for Parameter Store events
resource "aws_sns_topic" "neptune_parameter_topic" {
  name = "neptune-autoscale-parameter-topic-${var.suffix}"
  tags = var.tags
}

# CloudWatch Event Rule for Parameter Store changes
resource "aws_cloudwatch_event_rule" "parameter_change" {
  name        = "neptune-autoscale-parameter-change-${var.suffix}"
  description = "Trigger Neptune auto-scale Lambda when parameter changes"

  event_pattern = jsonencode({
    source      = ["aws.ssm"]
    detail-type = ["Parameter Store Change"]
    detail = {
      name        = [aws_ssm_parameter.neptune_autoscale_trigger.name]
      operation   = ["Update"]
    }
  })

  tags = var.tags
}

# EventBridge target to publish to SNS
resource "aws_cloudwatch_event_target" "parameter_to_sns" {
  rule      = aws_cloudwatch_event_rule.parameter_change.name
  target_id = "SendToSNS"
  arn       = aws_sns_topic.neptune_parameter_topic.arn
}

# SNS subscription to invoke Lambda
resource "aws_sns_topic_subscription" "neptune_lambda_sub" {
  topic_arn = aws_sns_topic.neptune_parameter_topic.arn
  protocol  = "lambda"
  endpoint  = module.neptune_autoscale_lambda.lambda_arn
}

# Allow SNS to invoke Lambda
resource "aws_lambda_permission" "allow_sns_invoke_neptune" {
  statement_id  = "AllowExecutionFromSNS"
  action        = "lambda:InvokeFunction"
  function_name = local.lambda_name
  principal     = "sns.amazonaws.com"
  source_arn    = aws_sns_topic.neptune_parameter_topic.arn
}

# SNS Topic Policy to allow EventBridge to publish
resource "aws_sns_topic_policy" "neptune_parameter_policy" {
  arn = aws_sns_topic.neptune_parameter_topic.arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = "events.amazonaws.com"
        }
        Action   = "SNS:Publish"
        Resource = aws_sns_topic.neptune_parameter_topic.arn
      }
    ]
  })
}

