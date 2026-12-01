import type { PrismaClient } from "@prisma/client";
import { positiveInt } from "./modelBudget.js";

export class RecordRetention {
  constructor(private readonly prisma: PrismaClient) {}

  async deleteDiagnosis(id: string, userId: string, admin: boolean) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.diseaseDiagnosis.findFirst({ where: { id, ...(admin ? {} : { userId }) }, select: {
        imageUrl: true, annotatedImageUrl: true, videoUrl: true, keyFrames: true,
      } });
      if (!row) return null;
      await tx.warning.deleteMany({ where: { diagnosisId: id } });
      await tx.agentActionLog.deleteMany({ where: { diagnosisId: id } });
      await tx.diseaseDiagnosis.delete({ where: { id } });
      return row;
    });
  }

  async deletePatrol(id: string, userId: string, admin: boolean) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.patrolRecord.findFirst({ where: { id, ...(admin ? {} : { userId }) }, select: { imageUrl: true, userId: true } });
      if (!row) return null;
      if (id.startsWith("demo-") && id.endsWith("-report")) {
        await tx.patrolDemoRun.deleteMany({ where: { id: id.slice(0, -7), userId: row.userId } });
      }
      await tx.warning.deleteMany({ where: { patrolRecordId: id } });
      await tx.agentActionLog.deleteMany({ where: { patrolRecordId: id } });
      await tx.patrolRecord.delete({ where: { id } });
      return row;
    });
  }

  async expire() {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
    await this.prisma.knowledgeRetrievalLog.deleteMany({
      where: { createdAt: { lt: ago(positiveInt(process.env.RETRIEVAL_LOG_RETENTION_DAYS, 30)) } },
    });
    const cutoff = ago(positiveInt(process.env.FIELD_RECORD_RETENTION_DAYS, 90));
    for (const row of await this.prisma.diseaseDiagnosis.findMany({
      where: { createdAt: { lt: cutoff } }, select: { id: true }, take: 200, orderBy: { createdAt: "asc" },
    })) await this.deleteDiagnosis(row.id, "", true);
    for (const row of await this.prisma.patrolRecord.findMany({
      where: { createdAt: { lt: cutoff } }, select: { id: true }, take: 200, orderBy: { createdAt: "asc" },
    })) await this.deletePatrol(row.id, "", true);
  }
}
