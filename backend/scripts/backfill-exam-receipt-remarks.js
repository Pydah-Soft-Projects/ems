'use strict';

require('dotenv').config();
const { createExamPortalDataSource } = require('../src/database/data-source');
const { ExamType } = require('../src/exam/schemas/exam.enums');
const { FeeManagementService } = require('../src/fee-management/fee-management.service');
const {
  connectFeeManagementMongo,
  disconnectFeeManagementMongo,
} = require('../src/fee-management/connection');

async function main() {
  const apply = process.argv.includes('--apply');
  console.log(apply ? '=== APPLY MODE (updating remarks only) ===' : '=== DRY-RUN MODE (no database writes) ===');

  await connectFeeManagementMongo();
  const feeManagement = new FeeManagementService();
  if (!feeManagement.isEnabled()) {
    console.error('Fee Management MongoDB is not configured (FEE_MANAGEMENT_MONGODB_URI missing).');
    process.exitCode = 1;
    return;
  }

  const ds = createExamPortalDataSource();
  await ds.initialize();

  try {
    const { Transaction } = feeManagement.getModels();
    const txns = await Transaction.find({
      source: 'ems',
      emsFeeRecordId: { $ne: null },
    })
      .select('_id receiptNumber emsPaymentId emsFeeRecordId emsLineType remarks')
      .lean();

    console.log(`Found ${txns.length} EMS-sourced Fee Management transaction(s).`);
    if (txns.length === 0) return;

    const feeRecordIds = [...new Set(txns.map((t) => Number(t.emsFeeRecordId)).filter(Number.isFinite))];
    const paymentIds = [...new Set(txns.map((t) => Number(t.emsPaymentId)).filter(Number.isFinite))];

    const feeRecordById = new Map();
    for (let i = 0; i < feeRecordIds.length; i += 500) {
      const chunk = feeRecordIds.slice(i, i + 500);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = await ds.query(
        `
        SELECT fr.id, fr.examId, fr.examType, fr.selectedSubjectIds,
               e.name AS examName, e.type AS examDefaultType, e.yearOfStudy, e.semester
        FROM exam_fee_records fr
        LEFT JOIN exams e ON e.id = fr.examId
        WHERE fr.id IN (${placeholders})
        `,
        chunk,
      );
      for (const r of rows) {
        let selectedIds = [];
        if (Array.isArray(r.selectedSubjectIds)) {
          selectedIds = r.selectedSubjectIds;
        } else if (typeof r.selectedSubjectIds === 'string' && r.selectedSubjectIds.trim()) {
          try {
            selectedIds = JSON.parse(r.selectedSubjectIds);
          } catch {
            selectedIds = r.selectedSubjectIds.split(',').map((v) => Number(v.trim())).filter(Number.isFinite);
          }
        }
        feeRecordById.set(Number(r.id), {
          id: Number(r.id),
          examId: r.examId != null ? Number(r.examId) : null,
          examType: r.examType,
          selectedSubjectIds: Array.isArray(selectedIds) ? selectedIds : [],
          exam: r.examName
            ? {
                name: r.examName,
                type: r.examDefaultType,
                yearOfStudy: r.yearOfStudy != null ? Number(r.yearOfStudy) : null,
                semester: r.semester != null ? Number(r.semester) : null,
              }
            : null,
        });
      }
    }

    const paymentRemarksById = new Map();
    for (let i = 0; i < paymentIds.length; i += 500) {
      const chunk = paymentIds.slice(i, i + 500);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = await ds.query(
        `SELECT id, remarks FROM payments WHERE id IN (${placeholders}) AND remarks IS NOT NULL AND TRIM(remarks) <> ''`,
        chunk,
      );
      for (const r of rows) {
        paymentRemarksById.set(Number(r.id), r.remarks);
      }
    }

    const supplyExamIds = [
      ...new Set(
        Array.from(feeRecordById.values())
          .filter(
            (fr) => {
              const t = String(fr.examType || fr.exam?.type || '').trim().toLowerCase();
              return (t === ExamType.SUPPLY || t === ExamType.SPECIAL_SUPPLY) && fr.examId;
            },
          )
          .map((fr) => Number(fr.examId)),
      ),
    ];

    const examSubjectsByExamId = new Map();
    if (supplyExamIds.length > 0) {
      const placeholders = supplyExamIds.map(() => '?').join(',');
      const esRows = await ds.query(
        `
        SELECT es.examId, es.subjectId, s.name AS subjectName
        FROM exam_subjects es
        INNER JOIN subjects s ON s.id = es.subjectId
        WHERE es.examId IN (${placeholders})
        `,
        supplyExamIds,
      );
      for (const es of esRows) {
        const list = examSubjectsByExamId.get(Number(es.examId)) || [];
        list.push({ subjectId: Number(es.subjectId), subjectName: es.subjectName });
        examSubjectsByExamId.set(Number(es.examId), list);
      }
    }

    let wouldUpdate = 0;
    let alreadyUpToDate = 0;
    let skippedNoFeeRecord = 0;
    const samples = [];
    const bulkOps = [];

    for (const txn of txns) {
      const fr = feeRecordById.get(Number(txn.emsFeeRecordId));
      if (!fr || !fr.exam) {
        skippedNoFeeRecord++;
        continue;
      }

      const appliedType = String(fr.examType || fr.exam?.type || '').trim().toLowerCase();
      let subjectNames = [];
      if (
        (!txn.emsLineType || txn.emsLineType === 'exam_fee') &&
        (appliedType === ExamType.SUPPLY || appliedType === ExamType.SPECIAL_SUPPLY) &&
        Array.isArray(fr.selectedSubjectIds) &&
        fr.selectedSubjectIds.length > 0
      ) {
        const wanted = new Set(fr.selectedSubjectIds.map((id) => Number(id)));
        const esList = examSubjectsByExamId.get(Number(fr.examId)) || [];
        const seen = new Set();
        for (const es of esList) {
          if (!wanted.has(es.subjectId)) continue;
          const name = es.subjectName ? String(es.subjectName).trim() : null;
          if (name && !seen.has(name)) {
            seen.add(name);
            subjectNames.push(name);
          }
        }
      }

      const customRemarks = txn.emsPaymentId ? paymentRemarksById.get(Number(txn.emsPaymentId)) || null : null;

      let newRemarks = txn.remarks;
      if (txn.emsLineType === 'late_fee') {
        newRemarks = feeManagement.formatExamReceiptRemarks(
          'Exam late fee',
          fr.exam,
          null,
          { examType: fr.examType || fr.exam?.type },
        );
      } else if (txn.emsLineType === 'bank_charges') {
        newRemarks = feeManagement.formatExamReceiptRemarks(
          'Bank charges (online payment)',
          fr.exam,
          customRemarks,
          { examType: fr.examType || fr.exam?.type },
        );
      } else {
        newRemarks = feeManagement.formatExamReceiptRemarks(
          'Exam fee',
          fr.exam,
          customRemarks,
          { examType: fr.examType || fr.exam?.type, subjectNames },
        );
      }

      if (String(txn.remarks || '') === String(newRemarks || '')) {
        alreadyUpToDate++;
        continue;
      }

      wouldUpdate++;
      if (samples.length < 5) {
        samples.push({
          receiptNumber: txn.receiptNumber,
          lineType: txn.emsLineType || 'exam_fee',
          before: txn.remarks || null,
          after: newRemarks,
        });
      }

      if (apply) {
        bulkOps.push({
          updateOne: {
            filter: { _id: txn._id },
            update: { $set: { remarks: newRemarks } },
          },
        });
      }
    }

    if (apply && bulkOps.length > 0) {
      for (let i = 0; i < bulkOps.length; i += 500) {
        await Transaction.collection.bulkWrite(bulkOps.slice(i, i + 500), { ordered: false });
      }
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? 'APPLIED' : 'DRY_RUN',
          totalEmsTransactions: txns.length,
          wouldUpdate,
          alreadyUpToDate,
          skippedNoFeeRecord,
          samples,
        },
        null,
        2,
      ),
    );
  } finally {
    await ds.destroy();
    await disconnectFeeManagementMongo();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
