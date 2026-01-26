# Engage-Neptune-Scale

A Lambda that manages Neptune database read replica scaling based on SSM Parameter Store triggers

This project's short name is "scale". This name is used for the AWS pipeline and the deployed Lambda function.

## How to Deploy

This project is deployed in multiple stages:
1. In the repository [webcore-pipelines](https://github.com/PGEDigitalCatalyst/webcore-pipelines), a build pipeline is created to build the Lambda function and store it in an S3 bucket. This build pipeline is created by either devpipe01 or qapipe01 TFC workspaces.
2. A module, mrad-webcore-lmscaleneptune, defined in the [pge-terraform-modules](https://github.com/pgetech/pge-terraform-modules) repository, is used to deploy the Lambda function to either dev or qa environments. This module is used by the devinfra01 and qainfra01 workspaces.

## How to Develop

This project requires nodejs v20 and aws-sdk v3. Run `npm install` to install the required packages. Currently the main dependencies are AWS Neptune Client and AWS SSM Client. Cloud Utilities is used, but is listed in the devDependencies section because we use a Lambda layer for that functionality.

## Tests

Run `npm run test` then `npm run sonar` to run the SonarQube scanner. The scanner will run the tests and upload the results to the SonarQube server. The sonar-scanner configuration is set to submit results for the `dev` branch only.

### Lambda Invocation

The module [node-lambda](https://github.com/motdotla/node-lambda) is used to run the Lambda function locally. After running npm install, cd to the src directory and run `npm run start:init`. This will create required files in the src directory. These files are ignored by `.gitignore` and are:

```
.env
context.json
deploy.env
event_sources.json
event.json
```

Please edit the `.env` file to remove AWS session-related environment variables.

To run the Lambda function, use `npm run start:debug` in the src directory.

## Branches

- `dev` is the default branch, feature branches should be created using `dev` as their parent. This branch is deployed to the dev environment.
- `qa` branch is deployed to QA environment.
- `freeze` branch is deployed to the QA environment.
- `pilot` branch is deployed to the Production environment.
- `main` branch is deployed to the Production environment.

