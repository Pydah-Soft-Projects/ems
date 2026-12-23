'use strict';

const { DataSource } = require('typeorm');
const { config } = require('../config');
const {
  buildExamPortalMysqlOptions,
  buildSqliteOptions,
} = require('./mysql-options');
const { Regulation } = require('../regulations/schemas/regulation.schema');
const { RegulationScope } = require('../regulations/schemas/regulation-scope.schema');
const { Subject } = require('../subjects/schemas/subject.schema');
const {
  SubjectMappingEntry,
} = require('../subjects/schemas/subject-mapping-entry.schema');
const {
  SubjectTypeEntity,
} = require('../subjects/schemas/subject-type.schema');
const {
  Exam,
  ExamSubject,
  LateFeeSlab,
  ExamScope,
} = require('../exam/schemas/exam.schema');
const {
  ExamFeeRecord,
  ExamApplication,
  Payment,
} = require('../exam/schemas/fee.schema');
const {
  MerchantStatement,
  MerchantStatementTxn,
} = require('../exam/schemas/merchant-statement.schema');
const {
  ResultUpload,
  SubjectResult,
} = require('../exam/schemas/result.schema');
const {
  PaymentGatewaySettings,
} = require('../settings/payment-gateway-settings.entity');
const {
  CanaraPaymentSettings,
} = require('../settings/canara-payment-settings.entity');
const { CanaraVPA } = require('../settings/canara-vpa.entity');
const {
  CanaraOauthAudit,
} = require('../settings/canara-oauth-audit.entity');
const {
  RegulationInternalSetting,
} = require('../settings/regulation-internal-settings.entity');
const {
  RegulationMarksAuditLog,
} = require('../settings/regulation-marks-audit.entity');
const { Professional } = require('../remuneration/schemas/professional.schema');
const {
  RemunerationBill,
} = require('../remuneration/schemas/remuneration-bill.schema');
const {
  EmsRole,
  EmsUser,
  EmsAuditLog,
} = require('../auth/schemas/ems-rbac.schema');
const { FeeHead } = require('../fee-management/schemas/fee-head.schema');
const {
  RevaluationNotification,
  RevaluationApplication,
} = require('../revaluation/schemas/revaluation-notification.schema');
const { StudentMark } = require('../exam/schemas/student-mark.schema');
const { InternalMarksLock } = require('../exam/schemas/internal-marks-lock.schema');
const { SeatingRoom } = require('../seating/schemas/seating-room.schema');
const { SeatingPlan } = require('../seating/schemas/seating-plan.schema');
const { DueManagementOverride } = require('../sdms/entities/due-override.entity');

const entities = [
  Regulation,
  RegulationScope,
  Subject,
  SubjectMappingEntry,
  SubjectTypeEntity,
  Exam,
  ExamSubject,
  LateFeeSlab,
  ExamScope,
  ExamFeeRecord,
  ExamApplication,
  Payment,
  MerchantStatement,
  MerchantStatementTxn,
  ResultUpload,
  SubjectResult,
  StudentMark,
  InternalMarksLock,
  PaymentGatewaySettings,
  CanaraPaymentSettings,
  CanaraVPA,
  CanaraOauthAudit,
  RegulationInternalSetting,
  RegulationMarksAuditLog,
  Professional,
  RemunerationBill,
  EmsRole,
  EmsUser,
  EmsAuditLog,
  FeeHead,
  RevaluationNotification,
  RevaluationApplication,
  SeatingRoom,
  SeatingPlan,
  DueManagementOverride,
];

function createExamPortalDataSource() {
  const base = config.simulate.useSqlite
    ? buildSqliteOptions(config.simulate.sqlitePath)
    : buildExamPortalMysqlOptions();

  return new DataSource({
    ...base,
    entities,
    logging: false,
  });
}

module.exports = { entities, createExamPortalDataSource };
