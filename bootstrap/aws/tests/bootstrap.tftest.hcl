mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111122223333" }
  }
  mock_resource "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" }
  }
  mock_resource "aws_iam_policy" {
    defaults = { arn = "arn:aws:iam::111122223333:policy/boundary" }
  }
}

variables {
  github_repository = "YanisRamy/terraform-multicloud"
}

run "only_this_repository_can_deploy" {
  assert {
    condition = (
      jsondecode(aws_iam_role.deploy.assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"]
      == "repo:YanisRamy/terraform-multicloud:environment:production"
    )
    error_message = "The role must be limited to one repository and one environment."
  }
}

run "no_way_to_become_administrator" {
  assert {
    condition = alltrue([
      for s in jsondecode(aws_iam_role_policy.iam.policy).Statement :
      try(s.Condition.StringEquals["iam:PermissionsBoundary"], "") != ""
      if length(setintersection(toset(flatten([s.Action])), ["iam:CreateRole", "iam:PutRolePolicy", "iam:AttachRolePolicy"])) > 0
    ])
    error_message = "A role must not be created or extended without the boundary."
  }

  assert {
    condition = length(setintersection(
      toset(flatten([for s in jsondecode(aws_iam_role_policy.iam.policy).Statement : s.Action])),
      ["iam:*", "iam:DeleteRolePermissionsBoundary", "iam:PutRolePermissionsBoundary", "iam:CreatePolicyVersion", "iam:UpdateAssumeRolePolicy"]
    )) == 0
    error_message = "The boundary must not be removable."
  }
}

run "rejects_wildcard_repository" {
  command = plan

  variables {
    github_repository = "YanisRamy/*"
  }

  expect_failures = [var.github_repository]
}
