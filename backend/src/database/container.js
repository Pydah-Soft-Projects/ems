'use strict';

const { AppError } = require('../common/errors');
const { AuthService } = require('../auth/auth.service');
const { UsersService } = require('../auth/users.service');
const { RegulationsService } = require('../regulations/regulations.service');
const { SubjectsService } = require('../subjects/subjects.service');
const { ExamService } = require('../exam/exam.service');
const { RevaluationService } = require('../revaluation/revaluation.service');
const { SeatingService } = require('../seating/seating.service');
const { SeatingRoom } = require('../seating/schemas/seating-room.schema');
const { SeatingPlan } = require('../seating/schemas/seating-plan.schema');
const { createSdmsService } = require('../sdms/sdms.service');
const { Regulation } = require('../regulations/schemas/regulation.schema');
const { RegulationScope } = require('../regulations/schemas/regulation-scope.schema');
const { Subject } = require('../subjects/schemas/subject.schema');
const {
  SubjectMappingEntry,
} = require('../subjects/schemas/subject-mapping-entry.schema');
const {
  SubjectTypeEntity,
} = require('../subjects/schemas/subject-type.schema');
const { Exam, ExamSubject, ExamScope } = require('../exam/schemas/exam.schema');
const {
  ExamFeeRecord,
  Payment,
  ExamApplication,
} = require('../exam/schemas/fee.schema');
const {
  MerchantStatement,
  MerchantStatementTxn,
} = require('../exam/schemas/merchant-statement.schema');
const { ResultUpload, SubjectResult } = require('../exam/schemas/result.schema');
const { StudentMark } = require('../exam/schemas/student-mark.schema');
const { InternalMarksLock } = require('../exam/schemas/internal-marks-lock.schema');
const { ResultsService } = require('../exam/results.service');
const { MarksService } = require('../exam/marks.service');
const { SelfOnlineService } = require('../exam/self-online.service');
const { CanaraQrService } = require('../exam/canara/canara-qr.service');
const {
  PaymentGatewaySettings,
} = require('../settings/payment-gateway-settings.entity');
const {
  CanaraPaymentSettings,
} = require('../settings/canara-payment-settings.entity');
const {
  CanaraOauthAudit,
} = require('../settings/canara-oauth-audit.entity');
const { CanaraVPA } = require('../settings/canara-vpa.entity');
const {
  RegulationInternalSetting,
} = require('../settings/regulation-internal-settings.entity');
const {
  RegulationMarksAuditLog,
} = require('../settings/regulation-marks-audit.entity');
const { SettingsService } = require('../settings/settings.service');
const {
  CanaraSettingsService,
} = require('../settings/canara-settings.service');
const { CanaraVpaService } = require('../settings/canara-vpa.service');
const {
  RegulationInternalSettingsService,
} = require('../settings/regulation-internal-settings.service');
const {
  FeeManagementService,
} = require('../fee-management/fee-management.service');
const {
  FeeHeadsService,
} = require('../fee-management/fee-heads.service');
const { FeeHead: FeeHeadEntity } = require('../fee-management/schemas/fee-head.schema');
const { Professional } = require('../remuneration/schemas/professional.schema');
const {
  RemunerationBill,
} = require('../remuneration/schemas/remuneration-bill.schema');
const {
  ProfessionalsService,
} = require('../remuneration/professionals.service');
const {
  RemunerationService,
} = require('../remuneration/remuneration.service');
const {
  EmsRole,
  EmsUser,
  EmsAuditLog,
} = require('../auth/schemas/ems-rbac.schema');
const {
  RevaluationNotification,
  RevaluationApplication,
} = require('../revaluation/schemas/revaluation-notification.schema');
const { DueManagementOverride } = require('../sdms/entities/due-override.entity');

function createSdmsStub() {
  const unavailable = async () => {
    throw AppError.serviceUnavailable('Student database not connected');
  };
  return new Proxy(
    {},
    {
      get: () => unavailable,
    },
  );
}

function createServices(dataSource, studentDataSource) {
  const dueOverrideRepo = dataSource.getRepository(DueManagementOverride);
  const sdms = studentDataSource
    ? createSdmsService(studentDataSource, dueOverrideRepo)
    : createSdmsStub();

  const users = new UsersService(
    dataSource.getRepository(EmsRole),
    dataSource.getRepository(EmsUser),
    dataSource.getRepository(EmsAuditLog),
    sdms,
  );

  const feeManagement = new FeeManagementService(sdms);

  const revaluation = new RevaluationService(
    dataSource.getRepository(RevaluationNotification),
    dataSource.getRepository(RevaluationApplication),
    dataSource.getRepository(Regulation),
    dataSource.getRepository(Subject),
    dataSource.getRepository(SubjectMappingEntry),
    dataSource.getRepository(ExamFeeRecord),
    sdms,
    feeManagement,
  );

  const regulations = new RegulationsService(
    dataSource.getRepository(Regulation),
    dataSource.getRepository(RegulationScope),
    dataSource.getRepository(Subject),
    sdms,
  );

  const subjects = new SubjectsService(
    dataSource.getRepository(Subject),
    dataSource.getRepository(SubjectMappingEntry),
    dataSource.getRepository(Regulation),
    dataSource.getRepository(SubjectTypeEntity),
  );

  const settings = new SettingsService(
    dataSource.getRepository(PaymentGatewaySettings),
  );

  const canaraSettings = new CanaraSettingsService(
    dataSource.getRepository(CanaraPaymentSettings),
    dataSource.getRepository(CanaraOauthAudit),
  );
  const canaraVpas = new CanaraVpaService(
    dataSource.getRepository(CanaraVPA),
    canaraSettings,
  );
  canaraSettings.canaraVpas = canaraVpas;
  settings.setCanaraSettings(canaraSettings);

  const regulationInternalSettings = new RegulationInternalSettingsService(
    dataSource.getRepository(RegulationInternalSetting),
    dataSource.getRepository(Regulation),
    dataSource.getRepository(RegulationMarksAuditLog),
    dataSource.getRepository(RegulationScope),
    sdms,
  );

  const feeHeads = new FeeHeadsService(
    dataSource.getRepository(FeeHeadEntity),
    feeManagement,
    dataSource.getRepository(ExamFeeRecord),
    dataSource.getRepository(RegulationScope),
    dataSource.getRepository(Regulation),
  );

  const exam = new ExamService(
    dataSource.getRepository(Exam),
    dataSource.getRepository(ExamSubject),
    dataSource.getRepository(ExamFeeRecord),
    dataSource.getRepository(Payment),
    dataSource.getRepository(ExamScope),
    dataSource.getRepository(ExamApplication),
    dataSource.getRepository(SubjectResult),
    subjects,
    regulations,
    sdms,
    settings,
    feeManagement,
  );

  const selfOnline = new SelfOnlineService(
    dataSource.getRepository(Payment),
    dataSource.getRepository(ExamFeeRecord),
    dataSource.getRepository(MerchantStatement),
    dataSource.getRepository(MerchantStatementTxn),
    settings,
    exam,
  );

  const canaraQr = new CanaraQrService(
    dataSource.getRepository(Payment),
    dataSource.getRepository(ExamFeeRecord),
    canaraSettings,
    exam,
  );

  const results = new ResultsService(
    dataSource.getRepository(ResultUpload),
    dataSource.getRepository(SubjectResult),
    dataSource.getRepository(Exam),
    dataSource.getRepository(ExamApplication),
    sdms,
    dataSource.getRepository(StudentMark),
    dataSource.getRepository(Subject),
  );

  const marks = new MarksService(
    dataSource.getRepository(StudentMark),
    dataSource.getRepository(Exam),
    dataSource.getRepository(RevaluationNotification),
    dataSource.getRepository(ExamApplication),
    dataSource.getRepository(SubjectResult),
    dataSource.getRepository(ResultUpload),
    dataSource.getRepository(ExamFeeRecord),
    sdms,
    dataSource.getRepository(InternalMarksLock),
    dataSource.getRepository(ExamSubject),
    dataSource.getRepository(EmsAuditLog),
    regulationInternalSettings,
    dataSource.getRepository(SubjectMappingEntry),
    dataSource.getRepository(Regulation),
  );

  const auth = new AuthService(sdms, users);

  const professionals = new ProfessionalsService(
    dataSource.getRepository(Professional),
  );

  const remuneration = new RemunerationService(
    dataSource.getRepository(RemunerationBill),
    dataSource.getRepository(Professional),
    dataSource.getRepository(Exam),
    dataSource.getRepository(Regulation),
    professionals,
  );

  const seating = new SeatingService(
    dataSource.getRepository(SeatingRoom),
    dataSource.getRepository(SeatingPlan),
  );

  // Ensure system Super Admin role exists on startup
  users.ensureSystemRole().catch(() => undefined);

  return {
    auth,
    users,
    revaluation,
    regulations,
    subjects,
    exam,
    selfOnline,
    canaraQr,
    canaraSettings,
    canaraVpas,
    sdms,
    settings,
    feeManagement,
    feeHeads,
    results,
    marks,
    regulationInternalSettings,
    professionals,
    remuneration,
    seating,
  };
}

module.exports = { createServices };
