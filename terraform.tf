terraform {
  required_version = ">= 1.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.0"
    }
  }

  backend "remote" {
    organization = "pgetech"

    workspaces {
      prefix = "mrad-neptune-autoscale-"
    }
  }
}

provider "aws" {
  region = "us-west-2"

  default_tags {
    tags = {
      ManagedBy = "Terraform"
      Module    = "mrad-neptune-autoscale"
    }
  }
}

