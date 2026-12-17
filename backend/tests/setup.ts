// Test startup and Lambda imports with no cloud credentials or local database.
for (const name of [
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'AWS_PROFILE', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_ARN',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_CONTAINER_CREDENTIALS_FULL_URI',
  'DYNAMODB_ENDPOINT',
  'COGNITO_USER_POOL_ID', 'COGNITO_CLIENT_ID', 'DEMO_TOKEN_SIGNING_KEY',
  'AWS_LAMBDA_FUNCTION_NAME', 'AWS_EXECUTION_ENV',
]) delete process.env[name];

process.env.NODE_ENV = 'test';
process.env.PORT = '5000';
process.env.LOG_LEVEL = 'silent';
process.env.CORS_ORIGINS = 'http://localhost:5173,http://localhost:5174';
process.env.JSON_BODY_LIMIT_BYTES = '102400';
process.env.AWS_REGION = 'ap-south-1';
process.env.AWS_EC2_METADATA_DISABLED = 'true';
process.env.AUTH_MODE = 'disabled';
process.env.LOCAL_DEMO_AUTH_ENABLED = 'false';
process.env.AUTH_REQUIRED_SCOPES = '';
process.env.AUTH_RATE_LIMIT_PER_MINUTE = '60';
process.env.DEMO_LOGIN_RATE_LIMIT_PER_MINUTE = '10';
