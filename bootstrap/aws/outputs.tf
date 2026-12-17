output "github_variables" {
  description = "Variables to create in the GitHub environment. None of them is secret"
  value = {
    AWS_ROLE_ARN             = aws_iam_role.deploy.arn
    AWS_REGION               = var.region
    AWS_STATE_BUCKET         = aws_s3_bucket.state.bucket
    AWS_PERMISSIONS_BOUNDARY = aws_iam_policy.boundary.arn
  }
}
