import { z } from "zod";
import { prisma } from "../db";
import { UserError } from "../errors";
import { isLocalRuntime } from "../local-runtime";
import { lockReserve } from "./offline-reserve";

const side = z.enum(["cloud", "local"]);
export type Side = z.infer<typeof side>;
const issue = z.object({
  title: z.string(), cloud: z.string(), local: z.string(),
  // An allocated number means both records survive. Otherwise select one row version.
  next: z.string().optional(), localOnly: z.boolean().optional(),
});
export type SyncIssue = z.infer<typeof issue>;
const review = z.object({
  onlineUntil: z.number(), revision: z.string().length(64), issues: z.array(issue).min(1), choices: z.array(side).optional(),
});
export type SyncReview = z.infer<typeof review>;

export function pendingReview(checkpoint: unknown) {
  const saved = z.object({ review }).safeParse(checkpoint);
  return saved.success ? saved.data.review : null;
}

// Only disclose a boolean to other employees. A retry proves connectivity,
// but must never extend the write lease or change the approval revision.
export async function hasOnlineConflict(companyId: string) {
  if (isLocalRuntime()) return false;
  return !!await prisma.offlineDesktopSync.findFirst({
    where: {
      companyId, localMode: null, leaseUntil: { lte: new Date() },
      checkpoint: { path: ["review", "onlineUntil"], gt: Date.now() },
    },
    select: { companyId: true },
  });
}

type Actor = { companyId: string; userId: string };
async function masterState(db: Pick<typeof prisma, "offlineDesktopSync">, actor: Actor) {
  if (isLocalRuntime()) return null;
  return db.offlineDesktopSync.findFirst({
    where: {
      companyId: actor.companyId, localMode: null, leaseUntil: { lte: new Date() },
      company: { platformBlockedAt: null, offlineReserve: {
        phase: "ONLINE", master: { userId: actor.userId, role: "OWNER", platformBlockedAt: null },
        workstation: { pairedAt: { not: null } },
      } },
    },
    select: { checkpoint: true },
  });
}

export async function masterReview(actor: Actor) {
  return pendingReview((await masterState(prisma, actor))?.checkpoint);
}

const submission = review.pick({ revision: true }).extend({ choices: z.array(side) }).strict();
export async function submitReview(actor: Actor, input: unknown) {
  const { revision, choices } = submission.parse(input);
  await prisma.$transaction(async tx => {
    await lockReserve(tx, actor.companyId);
    const state = await masterState(tx, actor);
    const current = pendingReview(state?.checkpoint);
    if (!current || current.revision !== revision || current.choices) {
      throw new UserError("Сверка уже изменилась. Обновите страницу.");
    }
    if (choices.length !== current.issues.length || current.issues.some((item, i) => item.localOnly && choices[i] !== "local")) {
      throw new UserError("Выберите доступное решение для каждого конфликта.");
    }
    await tx.offlineDesktopSync.update({
      where: { companyId: actor.companyId }, data: { checkpoint: { review: { ...current, choices } } },
    });
  });
}
