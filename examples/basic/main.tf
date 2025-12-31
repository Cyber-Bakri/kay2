# Example: Basic Usage

This example demonstrates the basic usage of the Neptune Auto-Scale Lambda module.

## Usage

```hcl
terraform {
  required_version = ">= 1.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = "us-west-2"
}

module "neptune_autoscale" {
  source = "app.terraform.io/pgetech/mrad-neptune-autoscale"

  node_env   = "dev"
  suffix     = "dev"
  prefix     = "mrad"
  git_branch = "main"

  tags = {
    AppID              = "2586"
    Environment        = "Dev"
    DataClassification = "Internal"
    CRIS               = "Low"
    Notify             = "neptune-devops@pge.com"
    Owner              = "AIP2,CIMP,CAT1"
    Compliance         = "None"
    Order              = "70039360"
  }
}

output "lambda_function_arn" {
  description = "The ARN of the deployed Lambda function"
  value       = module.neptune_autoscale.lambda_arn
}

output "sns_topic_arn" {
  description = "The ARN of the SNS topic"
  value       = module.neptune_autoscale.sns_topic_arn
}
```

## Deploy

```bash
terraform init
terraform plan
terraform apply
```

## Test the Lambda

After deployment, you can manually invoke the Lambda to test:

```bash
aws lambda invoke \
  --function-name mrad-neptune-autoscale-dev \
  --region us-west-2 \
  response.json

cat response.json
```

## Monitor

View logs in CloudWatch:

```bash
aws logs tail /aws/lambda/mrad-neptune-autoscale-dev --follow
```

