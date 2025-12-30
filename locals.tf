locals {
  account_num  = data.aws_caller_identity.current.account_id
  node_env     = var.node_env
  envname      = local.account_id_to_envname_table[local.account_num]
  subnet_id    = local.subnet_qualifier[local.envname]
  short_name   = "neptune-autoscale"
  suffix       = lower(var.suffix)
  prefix       = lower(var.prefix)
  lambda_name  = "${local.prefix}-${local.short_name}-${local.suffix}"
  s3_bucket    = "${local.prefix}-${local.lambda_name}-${local.suffix}-lambda-bucket"
  sumo_layer_arn = "arn:aws:lambda:us-west-2:663229965528:layer:sumologic-otel-lambda-nodejs-x86_64-v1-17-2:1"

  account_id_to_envname_table = {
    "990878119577" = "Dev",
    "471017339124" = "QA",
    "712648766496" = "Prod"
  }

  subnet_qualifier = {
    Dev  = "Dev-2",
    QA   = "QA",
    Prod = "Prod"
  }

  sumologic_endpoint = local.sumologic_endpoints[local.envname]

  sumologic_endpoints = {
    "Dev"  = "https://endpoint3.collection.us2.sumologic.com/receiver/v1/otlp/ZaVnC4dhaV2JT86PRNlbkCRG7Ga1XbeVQ8QGAhJtvAnAPZfnYY00vLey9rvqT47SVBmA2dx7ZFjjlGKMqiTWGy9jEVTHXHmvXo_-Dis8Cbo74Nt0zB-cQ=="
    "QA"   = "https://endpoint3.collection.us2.sumologic.com/receiver/v1/otlp/ZaVnC4dhaV2JT86PRNlbkCRG7Ga1XbeVQ8QGAhJtvAnAPZfnYY00vLey9rvqT47SVBmA2dx7ZFjjlGKMqiTWGy9jEVTHXHmvXo_-Dis8Cbo74Nt0zB-cQ=="
    "Prod" = "https://endpoint3.collection.us2.sumologic.com/receiver/v1/trace/ZaVnC4dhaV2VAbF7o7H7i5CALmurlwNOmEKtEtEx_voctcvk1bT3DKaaERVsJTCsH1Pyco2vT_hYcxDdd2GM42AtJopKFqcuAGcKEo98DlnjSMV-tsTW=="
  }
}

