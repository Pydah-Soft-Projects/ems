'use strict';

module.exports = () => ({
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '4000', 10),
  apiPrefix: process.env.API_PREFIX || 'api',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  jwt: {
    secret: process.env.JWT_SECRET || 'change-me',
    expiresIn: process.env.JWT_EXPIRES_IN || '1d',
  },
  logging: {
    level: process.env.LOG_LEVEL || 'info',
  },
  hrms: {
    mongodbUri: process.env.HRMS_MONGODB_URI || '',
    usersCollection: process.env.HRMS_USERS_COLLECTION || 'users',
    superAdminRole: process.env.HRMS_SUPER_ADMIN_ROLE || 'super_admin',
  },
  sdmsIntegration: {
    apiKey: process.env.SDMS_API_KEY || '',
  },
  feeManagement: {
    mongodbUri: process.env.FEE_MANAGEMENT_MONGODB_URI || '',
    examFeeHeadCode: process.env.FEE_MANAGEMENT_EXAM_FEE_HEAD_CODE || 'EXM01',
    backendUrl: process.env.FEES_BACKEND_URL || 'http://localhost:5000',
    printApiKey:
      process.env.FEES_PRINT_API_KEY || process.env.PRINT_API_KEY || '',
    frontendUrl: process.env.FEES_FRONTEND_URL || '',
  },
  examPortalDb: {
    host:
      process.env.EXAM_PORTAL_DB_HOST ||
      'student-database.cfu0qmo26gh3.ap-south-1.rds.amazonaws.com',
    port: parseInt(process.env.EXAM_PORTAL_DB_PORT || '3306', 10),
    user: process.env.EXAM_PORTAL_DB_USER || 'admin',
    password: process.env.EXAM_PORTAL_DB_PASSWORD || '',
    name: process.env.EXAM_PORTAL_DB_NAME || 'examination_portal',
    ssl: (process.env.EXAM_PORTAL_DB_SSL || 'true') === 'true',
    synchronize: (process.env.EXAM_PORTAL_DB_SYNCHRONIZE || 'true') === 'true',
  },
  studentDb: {
    host:
      process.env.STUDENT_DB_HOST ||
      'student-database.cfu0qmo26gh3.ap-south-1.rds.amazonaws.com',
    port: parseInt(process.env.STUDENT_DB_PORT || '3306', 10),
    user: process.env.STUDENT_DB_USER || 'admin',
    password: process.env.STUDENT_DB_PASSWORD || '',
    name: process.env.STUDENT_DB_NAME || 'student_database',
    ssl: (process.env.STUDENT_DB_SSL || 'true') === 'true',
  },
  academicDb: {
    host:
      process.env.ACADEMIC_DB_HOST ||
      process.env.STUDENT_DB_HOST ||
      'student-database.cfu0qmo26gh3.ap-south-1.rds.amazonaws.com',
    port: parseInt(
      process.env.ACADEMIC_DB_PORT || process.env.STUDENT_DB_PORT || '3306',
      10,
    ),
    user: process.env.ACADEMIC_DB_USER || process.env.STUDENT_DB_USER || 'admin',
    password:
      process.env.ACADEMIC_DB_PASSWORD || process.env.STUDENT_DB_PASSWORD || '',
    name: process.env.ACADEMIC_DB_NAME || 'academic_portal',
    ssl:
      (process.env.ACADEMIC_DB_SSL || process.env.STUDENT_DB_SSL || 'true') ===
      'true',
  },
  simulate: {
    useSqlite: process.env.SIMULATE_USE_SQLITE === 'true',
    sqlitePath: process.env.SIMULATE_SQLITE_PATH || './data/simulate.sqlite',
  },
  ppg: {
    baseUrl: process.env.PPG_BASE_URL || 'http://localhost:5005/api/v1',
    checkoutUrl: process.env.PPG_CHECKOUT_URL || '',
    appKey: process.env.PPG_APP_KEY || '',
    appSecret: process.env.PPG_APP_SECRET || '',
    webhookSecret: process.env.PPG_WEBHOOK_SECRET || '',
    sdkUrl: process.env.PPG_SDK_URL || 'http://localhost:5005/sdk/ppg.js',
  },
  selfOnline: {
    enabled: (process.env.SELF_ONLINE_ENABLED || '').toLowerCase() === 'true',
    upiId: process.env.SELF_ONLINE_UPI_ID || '',
    merchantName: process.env.SELF_ONLINE_MERCHANT_NAME || '',
    paymentNote: process.env.SELF_ONLINE_PAYMENT_NOTE || '',
    expiryHours: parseInt(process.env.SELF_ONLINE_EXPIRY_HOURS || '0', 10) || 0,
  },
  canara: {
    enabled: (process.env.CANARA_ENABLED || '').toLowerCase() === 'true',
    mockMode: (process.env.CANARA_MOCK_MODE || '').toLowerCase() === 'true',
    clientId: process.env.CANARA_CLIENT_ID || '',
    clientSecret: process.env.CANARA_CLIENT_SECRET || '',
    baseUrl:
      process.env.CANARA_BASE_URL || 'https://api.canarauat.bank.in',
    scope: process.env.CANARA_SCOPE || '',
    oauthRedirectUri: process.env.CANARA_OAUTH_REDIRECT_URI || '',
    mid: process.env.CANARA_MID || '',
    accountNumber: process.env.CANARA_ACCOUNT_NUMBER || '2400201001060',
    symmetricKey: process.env.CANARA_SYMMETRIC_KEY || '',
    privateKeyPem: process.env.CANARA_PRIVATE_KEY_PEM || '',
    publicCertPem: process.env.CANARA_PUBLIC_CERT_PEM || '',
  },
  publicAppUrl:
    process.env.PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.CORS_ORIGIN ||
    'http://localhost:3000',
  publicApiUrl:
    process.env.PUBLIC_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    `http://localhost:${parseInt(process.env.PORT || '4000', 10)}`,
  crm: {
    backendUrl:
      process.env.CRM_BACKEND_URL ||
      process.env.VITE_CRM_BACKEND_URL ||
      process.env.NEXT_PUBLIC_CRM_BACKEND_URL ||
      'https://crm.pydah.edu.in',
    frontendUrl:
      process.env.CRM_FRONTEND_URL ||
      process.env.VITE_CRM_FRONTEND_URL ||
      process.env.NEXT_PUBLIC_CRM_FRONTEND_URL ||
      'https://crm.pydah.edu.in',
    portalId: process.env.EMS_SSO_PORTAL_ID || 'examination-portal',
  },
});
