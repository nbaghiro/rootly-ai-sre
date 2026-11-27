import type { ActionKind, Evidence, SuggestedAction } from "../../shared/types";
import { EXTERNAL_DEPENDENCIES } from "../data/org";
import type { FeatureFlag } from "../data/world";

/** Actions that change production state need a concrete target to act on. */
const NEEDS_TARGET: Partial<Record<ActionKind, Evidence["kind"][]>> = {
    rollback_deploy: ["deploy"],
    revert_pr: ["pull_request"],
    flip_flag: ["deploy", "pull_request", "log_cluster"],
    check_dependency: ["dependency"],
};

export interface RenderContext {
    alertService: string;
    flags: FeatureFlag[];
    evidence: Evidence[];
}

export type RenderResult =
    { ok: true; command?: string; link?: string } | { ok: false; reason: string };

/**
 * Renders the command for an action from templates and the evidence it targets. The model
 * chooses what to do; it never writes the command, so it cannot invent a SHA or a flag.
 */
export function renderCommand(
    kind: ActionKind,
    target: Evidence | undefined,
    ctx: RenderContext,
): RenderResult {
    const allowed = NEEDS_TARGET[kind];
    if (allowed && (!target || !allowed.includes(target.kind))) {
        return { ok: false, reason: `${kind} needs a ${allowed.join(" or ")} target` };
    }
    const service = target?.service ?? ctx.alertService;
    switch (kind) {
        case "rollback_deploy": {
            if (target?.kind !== "deploy") break;
            const { deploy } = target;
            if (deploy.kind === "config") {
                return {
                    ok: true,
                    command: `git -C ${deploy.repo.split("/")[1]} revert --no-edit ${deploy.sha.slice(0, 7)}`,
                };
            }
            return {
                ok: true,
                command: `kubectl -n production rollout undo deployment/${deploy.service}`,
            };
        }
        case "revert_pr": {
            if (target?.kind !== "pull_request") break;
            const { pr } = target;
            return {
                ok: true,
                command: `git revert --no-edit ${pr.mergeSha.slice(0, 7)}  # ${pr.repo}#${pr.number}`,
                link: `https://github.com/${pr.repo}/pull/${pr.number}`,
            };
        }
        case "flip_flag": {
            if (target?.kind === "log_cluster") {
                const text = [
                    target.cluster.template,
                    ...target.cluster.samples.map((l) => l.message),
                ].join("\n");
                const flag = ctx.flags.find((f) => text.includes(f.key));
                if (!flag) return { ok: false, reason: "no feature flag named in the cited logs" };
                return {
                    ok: true,
                    command: `halyard flags set ${flag.key} --segment everyone --rollout 0`,
                };
            }
            const prs = ctx.evidence.filter(
                (e): e is Extract<Evidence, { kind: "pull_request" }> =>
                    e.kind === "pull_request" &&
                    (e.id === target?.id ||
                        (target?.kind === "deploy" && target.prIds.includes(e.id))),
            );
            const patch = prs.flatMap((p) => p.pr.files.map((f) => f.patch)).join("\n");
            const flag = ctx.flags.find((f) => patch.includes(f.key));
            if (!flag) return { ok: false, reason: "no feature flag found in the cited change" };
            // A change that adds the flag without a rollout line means it was off before.
            const previous = /^-\s+rollout:\s*(\d+)/m.exec(patch)?.[1] ?? "0";
            return {
                ok: true,
                command: `halyard flags set ${flag.key} --segment everyone --rollout ${previous}`,
            };
        }
        case "enable_failover": {
            const owner = target?.kind === "dependency" ? target.service : service;
            const flag = ctx.flags.find((f) => f.service === owner && f.key.includes("failover"));
            return flag
                ? { ok: true, command: `halyard flags set ${flag.key} --rollout 100` }
                : { ok: true };
        }
        case "check_dependency": {
            if (target?.kind !== "dependency") break;
            const external = EXTERNAL_DEPENDENCIES[target.target];
            if (external?.statusPage) {
                return {
                    ok: true,
                    command: `curl -s ${external.statusPage}/api/v2/status.json | jq .status`,
                    link: external.statusPage,
                };
            }
            return {
                ok: true,
                command: `kubectl -n production get pods -l app=${target.target} -o wide`,
            };
        }
        case "scale_out":
            return {
                ok: true,
                command: `kubectl -n production patch hpa ${service} --type merge -p '{"spec":{"maxReplicas":<n>}}'`,
            };
        case "restart":
            return {
                ok: true,
                command: `kubectl -n production rollout restart deployment/${service}`,
            };
        default:
            return { ok: true };
    }
    return { ok: true };
}

export function riskOf(
    kind: ActionKind,
    proposed: SuggestedAction["risk"],
): SuggestedAction["risk"] {
    // Never let a reasoner downplay the risk of a production change.
    const floor: Partial<Record<ActionKind, SuggestedAction["risk"]>> = {
        revert_pr: "medium",
        enable_failover: "medium",
    };
    const order = ["low", "medium", "high"] as const;
    const min = floor[kind];
    if (!min) return proposed;
    return order.indexOf(proposed) >= order.indexOf(min) ? proposed : min;
}
