// Test startup and Lambda imports with no cloud credentials or local database.
for (const name of [
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'AWS_PROFILE', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_ARN',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_CONTAINER_CREDENTIALS_FULL_URI',
  'DYNAMODB_ENDPOINT',
]) delete process.env[name];

process.env.NODE_ENV = 'test';
process.env.PORT = '5000';
process.env.LOG_LEVEL = 'silent';
process.env.CORS_ORIGINS = 'http://localhost:5173,http://localhost:5174';
process.env.JSON_BODY_LIMIT_BYTES = '102400';
process.env.AWS_REGION = 'ap-south-1';
process.env.AWS_EC2_METADATA_DISABLED = 'true';
