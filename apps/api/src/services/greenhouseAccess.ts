import type { Prisma, PrismaClient } from "@prisma/client";
import { getGreenhouses } from "./sensorSimulator.js";

export class GreenhouseAccessError extends Error {}

export function ownedGreenhouses(userId: string, admin: boolean): Prisma.GreenhouseWhereInput {
  return admin ? {} : { ownerId: userId };
}

export const sharedDemoIds = getGreenhouses().map((greenhouse) => `simulation-${greenhouse.id}`);

export async function visibleGreenhouse(prisma: PrismaClient, id: string, userId: string, admin: boolean) {
  const demo = getGreenhouses().find((greenhouse) => greenhouse.id === id);
  if (demo) return demo;
  if (!id || id.startsWith("simulation-")) return null;
  const row = await prisma.greenhouse.findFirst({
    where: { id, ...ownedGreenhouses(userId, admin) },
    select: { id: true, name: true, location: true, area: true },
  });
  return row ? { ...row, location: row.location ?? undefined, area: row.area ?? undefined } : null;
}
