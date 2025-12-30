variable "node_env" {
  description = "The environment (dev, qa, prod)"
  type        = string
  default     = "dev"
}

variable "suffix" {
  description = "Suffix for resource naming"
  type        = string
  default     = "dev"
}

variable "prefix" {
  description = "Prefix for resource naming"
  type        = string
  default     = "mrad"
}

variable "tags" {
  description = "Tags to apply to all resources"
  type        = map(string)
  default     = {}
}

variable "git_branch" {
  description = "Git branch for TFC configuration"
  type        = string
  default     = "main"
}

