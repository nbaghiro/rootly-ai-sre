import type { Deploy, PullRequest } from "../../shared/types";

export const deployEvidenceId = (deploy: Deploy) => `deploy:${deploy.id}`;

export const prEvidenceId = (pr: Pick<PullRequest, "repo" | "number">) =>
    `pr:${pr.repo.split("/").at(-1)}#${pr.number}`;

export const metricEvidenceId = (key: string) => `metric:${key}`;

export const dependencyEvidenceId = (service: string, target: string) => `dep:${service}>${target}`;
