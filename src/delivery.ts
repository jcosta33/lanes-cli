import { createHash, randomUUID } from "node:crypto";
import { actorFor, loadConfig } from "./config";
import { GitHub, type Pull } from "./github";
import { LanesError } from "./runtime";
import type { Evidence, Lane, Pending } from "./state";
import {
  type Context,
  laneFor,
  assertOwner,
  assertCheckout,
  assertCurrent,
  begin,
  complete,
  assertRemote,
  activeDescendants,
} from "./context";

const fail = (message: string): never => {
  throw new LanesError("DELIVERY_BLOCKED", message);
};
const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const host = (ctx: Context) =>
  new GitHub(ctx.config.repository!, { signal: ctx.options.signal });
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const ghActorAllowed = (actor: string, reviewer: string) => eq(actor, reviewer);
const marker = (signature: string) => `lanes-evidence/v1 ${signature}`;
const trailer = (body: string, signature: string) =>
  body.split(/\r?\n/).at(-1) === marker(signature);
async function evidence(
  ctx: Context,
  lane: Lane,
): Promise<{ evidence: Evidence; patch: string }> {
  const { head, target } = await assertCurrent(ctx, lane);
  const mergeBase = await ctx.git.exec(["merge-base", target.sha, head]);
  const diff = await ctx.git.run([
    "-c",
    "diff.algorithm=myers",
    "diff",
    "--binary",
    "--full-index",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    mergeBase,
    head,
    "--",
  ]);
  if (diff.code) fail("Cannot produce review patch");
  const patchDigest = hash(diff.out);
  const signature = hash(
    JSON.stringify([
      "lanes-evidence/v1",
      lane.id,
      target.ref,
      target.sha,
      mergeBase,
      head,
      patchDigest,
      ctx.policyDigest,
    ]),
  );
  return {
    evidence: { head, base: target.sha, mergeBase, patchDigest, signature },
    patch: diff.out.toString("utf8"),
  };
}
function checkPull(
  ctx: Context,
  lane: Lane,
  p: Pull,
  head: string,
  base: string,
  ready = false,
): void {
  if (
    p.state !== "open" ||
    p.merged ||
    p.branch !== lane.branch ||
    p.base !== lane.target.ref.replace(/^refs\/heads\//, "") ||
    p.head !== head ||
    p.baseHead !== base ||
    !eq(p.headRepository, ctx.config.repository!) ||
    !eq(p.baseRepository, ctx.config.repository!) ||
    (ready && p.draft)
  )
    fail("Pull request identity, revision, base or readiness does not match");
  if (
    lane.publication?.number !== undefined &&
    lane.publication.number !== p.number
  )
    fail("Pull request number changed");
}
async function currentPull(
  ctx: Context,
  lane: Lane,
  head: string,
  base: string,
  ready = false,
): Promise<Pull> {
  if (!lane.publication?.number) return fail("Publication is missing");
  const p = await host(ctx).pull(lane.publication.number);
  checkPull(ctx, lane, p, head, base, ready);
  return p;
}
async function checkResults(
  ctx: Context,
  lane: Lane,
): Promise<{ head: string; results: Array<{ name: string; state: string }> }> {
  const head = await assertCheckout(ctx, lane);
  let current = true;
  try {
    await assertCurrent(ctx, lane);
  } catch {
    current = false;
  }
  const results: Array<{ name: string; state: string }> = [];
  if (ctx.config.provider === "local") {
    const names = new Set([
      "clean-worktree",
      "target-current",
      ...ctx.config.requiredChecks,
    ]);
    for (const name of names)
      results.push({
        name,
        state:
          name === "clean-worktree"
            ? (await ctx.git.clean(lane.path))
              ? "pass"
              : "fail"
            : name === "target-current"
              ? current
                ? "pass"
                : "fail"
              : "missing",
      });
  } else {
    const all = await host(ctx).checks(head);
    const names = new Set([
      ...all.map((c) => c.name),
      ...ctx.config.requiredChecks,
    ]);
    for (const name of names) {
      const matches = all.filter((c) => c.name === name);
      results.push({
        name,
        state:
          matches.length === 0
            ? "missing"
            : matches.length !== 1
              ? "ambiguous"
              : matches[0]!.state,
      });
    }
  }
  return { head, results };
}
async function reviewResults(
  ctx: Context,
  lane: Lane,
  ev: Evidence,
  p?: Pull,
): Promise<{ approvals: number; blocked: boolean }> {
  if (ctx.config.provider === "local") {
    const eligible = lane.reviews.filter(
      (r) =>
        r.signature === ev.signature &&
        !eq(r.reviewer, lane.owner) &&
        (!ctx.config.reviewers.length ||
          ctx.config.reviewers.some((x) => eq(x, r.reviewer))),
    );
    return {
      approvals: eligible.filter((r) => r.verdict === "approve").length,
      blocked: eligible.some((r) => r.verdict === "request-changes"),
    };
  }
  if (!p) return fail("Publication is missing");
  const latest = new Map<
    string,
    Awaited<ReturnType<GitHub["reviews"]>>[number]
  >();
  for (const r of await host(ctx).reviews(p.number))
    if (
      ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(
        r.state.toUpperCase(),
      )
    )
      latest.set(r.reviewer.toLowerCase(), r);
  let approvals = 0,
    blocked = false;
  for (const r of latest.values()) {
    const named = ctx.config.reviewers.some((x) => eq(x, r.reviewer));
    if (
      eq(r.reviewer, p.author) ||
      (!named &&
        (!["OWNER", "MEMBER", "COLLABORATOR"].includes(
          r.association.toUpperCase(),
        ) ||
          ctx.config.reviewers.length > 0))
    )
      continue;
    if (r.head !== ev.head) continue;
    if (r.state.toUpperCase() === "CHANGES_REQUESTED") blocked = true;
    else if (
      r.state.toUpperCase() === "APPROVED" &&
      trailer(r.body, ev.signature)
    )
      approvals++;
  }
  return { approvals, blocked };
}
export async function publish(
  ctx: Context,
  id: string,
  title?: string,
  body?: string,
) {
  const lane = laneFor(ctx, id);
  if (lane.phase !== "active") fail("Lane is not active");
  await assertOwner(ctx, lane);
  await assertCheckout(ctx, lane, true);
  const { head, target } = await assertCurrent(ctx, lane);
  const remote = await assertRemote(ctx, true);
  if (ctx.config.provider === "github") {
    const gh = host(ctx);
    if (
      (await gh.branchHead(target.ref.replace(/^refs\/heads\//, ""))) !==
      target.sha
    )
      fail("Remote base has advanced");
  }
  if (ctx.options.dryRun)
    return { dryRun: true, head, base: target.sha, remote };
  begin(ctx, {
    kind: "publish",
    laneId: id,
    before: head,
    target,
    operationId: randomUUID(),
  });
  await ctx.git.exec(
    ["push", "--", remote, `${head}:refs/heads/${lane.branch}`],
    lane.path,
  );
  const pushUrl = await ctx.git.exec(["remote", "get-url", "--push", remote]);
  const observed = await ctx.git.exec(
    ["ls-remote", "--heads", "--", pushUrl, `refs/heads/${lane.branch}`],
    lane.path,
  );
  if (observed !== `${head}\trefs/heads/${lane.branch}`)
    fail("Published branch could not be verified");
  let publication: Lane["publication"] = { head, base: target.sha };
  if (ctx.config.provider === "github") {
    const p = await host(ctx).publish({
      branch: lane.branch,
      base: target.ref.replace(/^refs\/heads\//, ""),
      head,
      title,
      body,
      number: lane.publication?.number,
    });
    checkPull(ctx, lane, p, head, target.sha);
    publication = { ...publication, number: p.number, url: p.url };
  }
  lane.publication = publication;
  complete(ctx);
  return { publication };
}
export async function review(
  ctx: Context,
  id: string,
  input: {
    verdict?: "approve" | "request-changes";
    signature?: string;
    body?: string;
  } = {},
) {
  const lane = laneFor(ctx, id);
  if (lane.phase !== "active") fail("Lane is not active");
  await assertCheckout(ctx, lane, true);
  const prepared = await evidence(ctx, lane);
  if (!input.verdict) return prepared;
  if (ctx.state.pending) fail("An operation requires recovery");
  if (input.signature !== prepared.evidence.signature)
    fail("Review signature is missing or stale");
  const actor = await actorFor(ctx.git, ctx.options.actor);
  if (eq(actor, lane.owner)) fail("Owner cannot review own lane");
  if (ctx.config.provider === "local") {
    if (
      ctx.config.reviewers.length &&
      !ctx.config.reviewers.some((x) => eq(x, actor))
    )
      fail("Reviewer is not authorized");
    if (ctx.options.dryRun)
      return { dryRun: true, reviewer: actor, ...prepared.evidence };
    lane.reviews = lane.reviews.filter((r) => !eq(r.reviewer, actor));
    lane.reviews.push({
      reviewer: actor,
      verdict: input.verdict,
      signature: prepared.evidence.signature,
    });
    ctx.save();
    return { reviewer: actor, verdict: input.verdict, ...prepared.evidence };
  }
  const gh = host(ctx),
    p = await currentPull(
      ctx,
      lane,
      prepared.evidence.head,
      prepared.evidence.base,
    ),
    remoteActor = await gh.authenticatedActor();
  if (eq(remoteActor, p.author))
    fail("Pull request author cannot review own change");
  if (
    ctx.config.reviewers.length &&
    !ctx.config.reviewers.some((x) => eq(x, remoteActor))
  )
    fail("Reviewer is not authorized");
  if (ctx.options.dryRun)
    return { dryRun: true, reviewer: remoteActor, ...prepared.evidence };
  const operationId = randomUUID(),
    reviewBody = `${input.body ?? ""}\n\nlanes-operation/v1 ${operationId}\n${marker(prepared.evidence.signature)}`;
  begin(ctx, {
    kind: "review",
    laneId: id,
    before: prepared.evidence.head,
    target: lane.target,
    publication: lane.publication,
    receipt: {
      reviewer: remoteActor,
      verdict: input.verdict,
      signature: prepared.evidence.signature,
    },
    operationId,
  });
  const result = await gh.submitReview(p.number, {
    head: prepared.evidence.head,
    verdict: input.verdict,
    body: reviewBody,
  });
  if (
    !eq(result.reviewer, remoteActor) ||
    result.state.toUpperCase() !==
      (input.verdict === "approve" ? "APPROVED" : "CHANGES_REQUESTED") ||
    (!ctx.config.reviewers.some((x) => eq(x, remoteActor)) &&
      !["OWNER", "MEMBER", "COLLABORATOR"].includes(
        result.association.toUpperCase(),
      )) ||
    !trailer(result.body, prepared.evidence.signature) ||
    !result.body.includes(`lanes-operation/v1 ${operationId}`)
  )
    fail("Submitted review could not be verified");
  complete(ctx);
  return {
    reviewer: remoteActor,
    verdict: input.verdict,
    ...prepared.evidence,
  };
}
export async function checks(ctx: Context, id: string) {
  const lane = laneFor(ctx, id);
  const result = await checkResults(ctx, lane);
  return { ...result, passed: result.results.every((r) => r.state === "pass") };
}
export async function merge(ctx: Context, id: string) {
  const lane = laneFor(ctx, id);
  if (lane.phase !== "active") fail("Lane is not active");
  await assertOwner(ctx, lane);
  await assertCheckout(ctx, lane, true);
  const { evidence: ev } = await evidence(ctx, lane);
  if (lane.parent && ctx.state.lanes[lane.parent]?.phase === "active")
    fail("Parent must be merged first");
  if (!(await ctx.git.isAncestor(ev.base, ev.head)))
    fail("Target must be integrated before merge");
  const descendants = activeDescendants(ctx, id).length > 0;
  let p: Pull | undefined;
  if (ctx.config.provider === "github")
    p = await currentPull(ctx, lane, ev.head, ev.base, true);
  else if (
    ctx.config.requirePublication &&
    (!lane.publication ||
      lane.publication.head !== ev.head ||
      lane.publication.base !== ev.base)
  )
    fail("Current publication required");
  const reviews = await reviewResults(ctx, lane, ev, p);
  if (reviews.blocked || reviews.approvals < ctx.config.approvals)
    fail("Required current approvals are missing or changes requested");
  const checked = await checkResults(ctx, lane);
  if (
    checked.head !== ev.head ||
    checked.results.some(
      (x) => ctx.config.requiredChecks.includes(x.name) && x.state !== "pass",
    )
  )
    throw new LanesError(
      "CHECKS_BLOCKED",
      "Required checks are not passing",
      checked.results,
    );
  if (ctx.config.provider === "local" && ctx.config.strategy !== "ff-only")
    fail("Local merge supports ff-only");
  if (
    ctx.config.provider === "github" &&
    (ctx.config.strategy === "ff-only" ||
      (descendants && ctx.config.strategy !== "merge"))
  )
    fail("Configured strategy cannot preserve active descendants");
  const localRef = lane.target.ref.startsWith("refs/heads/")
    ? lane.target.ref
    : `refs/heads/${lane.target.ref}`;
  const preflight = async (): Promise<void> => {
    const fresh = await evidence(ctx, lane);
    const policy = await loadConfig(ctx.git);
    if (
      fresh.evidence.signature !== ev.signature ||
      policy.policyDigest !== ctx.policyDigest
    )
      fail("Revision or trusted policy changed during merge checks");
    if (ctx.config.provider === "github") {
      const gh = host(ctx);
      await gh.requireStrictBase(p!.base);
      if ((await gh.branchHead(p!.base)) !== ev.base)
        fail("Remote base has advanced");
      await currentPull(ctx, lane, ev.head, ev.base, true);
    } else {
      if (ctx.config.requirePublication) {
        const remote = await assertRemote(ctx, true);
        const pushUrl = await ctx.git.exec([
          "remote",
          "get-url",
          "--push",
          remote,
        ]);
        const observed = await ctx.git.exec(
          ["ls-remote", "--heads", "--", pushUrl, `refs/heads/${lane.branch}`],
          lane.path,
        );
        if (observed !== `${ev.head}\trefs/heads/${lane.branch}`)
          fail("Published branch has changed");
      }
      if ((await ctx.git.resolve(localRef)) !== ev.base)
        fail("Local base has advanced");
      const tree = (await ctx.git.worktrees()).find(
        (t) => t.branch === localRef || t.branch === lane.target.ref,
      );
      if (
        tree &&
        (!(await ctx.git.clean(tree.path)) ||
          (await ctx.git.resolve("HEAD", tree.path)) !== ev.base)
      )
        fail("Base worktree is dirty or advanced");
    }
  };
  await preflight();
  if (ctx.options.dryRun)
    return {
      dryRun: true,
      head: ev.head,
      base: ev.base,
      reviews,
      checks: checked.results,
    };
  begin(ctx, {
    kind: "merge",
    laneId: id,
    before: ev.head,
    target: lane.target,
    publication: lane.publication,
    operationId: randomUUID(),
  });
  await preflight();
  let result: string;
  if (ctx.config.provider === "github") {
    const gh = host(ctx);
    result = (
      await gh.merge(
        p!.number,
        ev.head,
        ctx.config.strategy as "merge" | "squash" | "rebase",
        { base: p!.base, baseHead: ev.base },
      )
    ).sha;
    const merged = await gh.pull(p!.number);
    if (
      !merged.merged ||
      merged.state !== "closed" ||
      merged.head !== ev.head ||
      merged.mergeSha !== result
    )
      fail("Merge result could not be verified");
  } else {
    const tree = (await ctx.git.worktrees()).find(
      (t) => t.branch === localRef || t.branch === lane.target.ref,
    );
    if (tree) await ctx.git.exec(["merge", "--ff-only", ev.head], tree.path);
    else await ctx.git.exec(["update-ref", localRef, ev.head, ev.base]);
    result = await ctx.git.resolve(localRef);
    if (result !== ev.head) fail("Local merge result could not be verified");
  }
  lane.phase = "merged";
  lane.merged = { head: ev.head, result };
  complete(ctx);
  return { head: ev.head, result };
}
export async function recoverDelivery(ctx: Context, pending: Pending) {
  const lane = laneFor(ctx, pending.laneId);
  if (pending.kind === "review" && pending.receipt) {
    const actor = await actorFor(ctx.git, ctx.options.actor);
    if (
      !eq(actor, lane.owner) &&
      !ghActorAllowed(actor, pending.receipt.reviewer)
    ) {
      if (
        ctx.config.provider !== "github" ||
        !eq(await host(ctx).authenticatedActor(), pending.receipt.reviewer)
      )
        fail("Only owner or reviewer may recover review");
    }
  } else await assertOwner(ctx, lane);
  if (ctx.options.dryRun)
    return { dryRun: true, kind: pending.kind, id: lane.id };
  const gh = ctx.config.provider === "github" ? host(ctx) : undefined;
  if (pending.kind === "publish" && pending.before && pending.target) {
    const remote = await assertRemote(ctx, true);
    const pushUrl = await ctx.git.exec(["remote", "get-url", "--push", remote]);
    const observed = await ctx.git.exec(
      ["ls-remote", "--heads", "--", pushUrl, `refs/heads/${lane.branch}`],
      lane.path,
    );
    if (!observed) {
      complete(ctx);
      return { recovered: "no-effect" };
    }
    if (observed !== `${pending.before}\trefs/heads/${lane.branch}`)
      fail("Remote branch differs from pending publication");
    let publication: Lane["publication"] = {
      head: pending.before,
      base: pending.target.sha,
    };
    if (gh) {
      const p = await gh.findPull(lane.branch);
      if (!p) {
        complete(ctx);
        return { recovered: "branch-pushed" };
      }
      checkPull(ctx, lane, p, pending.before, pending.target.sha);
      publication = { ...publication, number: p.number, url: p.url };
    }
    lane.publication = publication;
    complete(ctx);
    return { recovered: "published", publication };
  }
  if (
    pending.kind === "review" &&
    gh &&
    pending.publication?.number &&
    pending.receipt &&
    pending.before &&
    pending.operationId &&
    pending.target
  ) {
    const p = await gh.pull(pending.publication.number);
    checkPull(ctx, lane, p, pending.before, pending.target!.sha);
    const matches = (await gh.reviews(p.number)).filter(
      (r) =>
        eq(r.reviewer, pending.receipt!.reviewer) &&
        r.head === pending.before &&
        trailer(r.body, pending.receipt!.signature) &&
        r.body
          .split(/\r?\n/)
          .includes(`lanes-operation/v1 ${pending.operationId}`) &&
        r.state.toUpperCase() ===
          (pending.receipt!.verdict === "approve"
            ? "APPROVED"
            : "CHANGES_REQUESTED"),
    );
    if (matches.length !== 1) fail("Review outcome is unknown");
    complete(ctx);
    return { recovered: "reviewed" };
  }
  if (pending.kind === "merge" && pending.before && pending.target) {
    let result: string;
    if (gh && pending.publication?.number) {
      const p = await gh.pull(pending.publication.number);
      if (p.state === "open" && !p.merged) {
        checkPull(ctx, lane, p, pending.before, pending.target.sha);
        complete(ctx);
        return { recovered: "no-effect" };
      }
      if (
        !p.merged ||
        p.state !== "closed" ||
        p.head !== pending.before ||
        !p.mergeSha ||
        p.branch !== lane.branch ||
        p.base !== pending.target.ref.replace(/^refs\/heads\//, "") ||
        !eq(p.baseRepository, ctx.config.repository!) ||
        !eq(p.headRepository, ctx.config.repository!)
      )
        fail("Merge outcome is unknown");
      result = p.mergeSha!;
    } else if (!gh) {
      result = await ctx.git.resolve(
        pending.target.ref.startsWith("refs/heads/")
          ? pending.target.ref
          : `refs/heads/${pending.target.ref}`,
      );
      if (result === pending.target.sha) {
        complete(ctx);
        return { recovered: "no-effect" };
      }
      if (result !== pending.before) fail("Base advanced beyond pending merge");
    } else return fail("Merge outcome is unknown");
    lane.phase = "merged";
    lane.merged = { head: pending.before, result };
    complete(ctx);
    return { recovered: "merged", result };
  }
  return fail("Pending delivery operation cannot be safely reconciled");
}
