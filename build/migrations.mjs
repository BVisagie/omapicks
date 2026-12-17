const FULL_SHA = /^[a-f0-9]{40}$/i;
const SAFE_OWNER = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/;
const SAFE_REPO = /^[a-zA-Z0-9._-]{1,100}$/;

export function parseGitHubSlug(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  let owner, repo;
  if (/^https?:\/\//i.test(raw)) {
    let parsed;
    try { parsed = new URL(raw); } catch { return null; }
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "github.com" || parsed.username || parsed.password || parsed.port) return null;
    const parts = parsed.pathname.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    if (parts.length !== 2) return null;
    [owner, repo] = parts;
  } else {
    const parts = raw.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    if (parts.length !== 2) return null;
    [owner, repo] = parts;
  }
  repo = repo.replace(/\.git$/i, "");
  if (!SAFE_OWNER.test(owner) || !SAFE_REPO.test(repo) || repo === "." || repo === "..") return null;
  return {
    owner,
    repo,
    slug: `${owner}/${repo}`,
    key: `${owner}/${repo}`.toLowerCase(),
    url: `https://github.com/${owner}/${repo}`
  };
}

// Offline 4-point ledger verification against registry.json's repositoryMigrations and active sourceIdentities.
// Supports multi-hop chains, detects cycles/ambiguities/identity mismatches, and flags ownership changes
// anywhere along the chain (including round-trips like alice -> bob -> alice).
export function resolveRegistryMigration({ pluginId, fromRepository, toRepository, registry, since = null, now = null }) {
  const from = parseGitHubSlug(fromRepository);
  const to = parseGitHubSlug(toRepository);
  if (!from || !to) return { status: "rejected", reason: "invalid-repository" };
  const sameSlug = from.key === to.key;
  if (!registry || registry.status !== "available" || !Array.isArray(registry.repositoryMigrations)) {
    return sameSlug ? { status: "none" } : { status: "rejected", reason: "registry-unavailable" };
  }
  const rawSinceTime = typeof since === "string" ? Date.parse(since) : Number.NaN;
  const nowTime = now instanceof Date ? now.getTime() : typeof now === "string" ? Date.parse(now) : Number.NaN;
  // A future-dated or invalid review timestamp can never prove an ownership transfer was reviewed.
  const sinceTime = Number.isFinite(rawSinceTime) && (!Number.isFinite(nowTime) || rawSinceTime <= nowTime)
    ? rawSinceTime
    : Number.NaN;

  // Filter ledger records belonging to this exact pluginId with valid endpoints and immutable IDs.
  const edges = [];
  for (const record of registry.repositoryMigrations) {
    if (!record || !Array.isArray(record.pluginIds) || !record.pluginIds.includes(pluginId)) continue;
    const edgeFrom = parseGitHubSlug(record.fromRepository);
    const edgeTo = parseGitHubSlug(record.toRepository);
    if (!edgeFrom || !edgeTo) continue;
    if (typeof record.nodeId !== "string" || !record.nodeId || !Number.isSafeInteger(record.databaseId) || record.databaseId <= 0) {
      return { status: "rejected", reason: "identity-mismatch" };
    }
    const observedAt = typeof record.observedAt === "string" ? record.observedAt : null;
    if (sameSlug && Number.isFinite(sinceTime) && observedAt && Number.isFinite(Date.parse(observedAt)) && Date.parse(observedAt) < sinceTime) {
      continue;
    }
    edges.push({
      from: edgeFrom,
      to: edgeTo,
      nodeId: record.nodeId,
      databaseId: record.databaseId,
      observedAt
    });
  }

  // For identical slugs, return "none" only if no post-review migration chain leaves from.key
  // (catches exact-name round trips like alice/tool -> bob/tool -> alice/tool).
  if (sameSlug && !edges.some((edge) => edge.from.key === from.key)) {
    return { status: "none" };
  }

  const sourceEntry = registry.sourceIdentities?.[pluginId];
  const sourceSlug = parseGitHubSlug(sourceEntry?.repo);
  const sourceIdentity = sourceEntry?.repositoryIdentity;
  if (!sourceSlug || !sourceIdentity || typeof sourceIdentity.nodeId !== "string" || !sourceIdentity.nodeId || !Number.isSafeInteger(sourceIdentity.databaseId) || sourceIdentity.databaseId <= 0) {
    return { status: "rejected", reason: "missing-source-identity" };
  }
  if (sourceSlug.key !== to.key) {
    return { status: "rejected", reason: "source-repo-mismatch" };
  }

  const visited = new Set(sameSlug ? [] : [from.key]);
  const hops = [];
  let cursor = from.key;
  while (hops.length === 0 || cursor !== to.key) {
    const outgoing = edges.filter((edge) => edge.from.key === cursor);
    if (outgoing.length === 0) return { status: "rejected", reason: "no-migration-path" };
    if (outgoing.length > 1) return { status: "rejected", reason: "ambiguous-chain" };
    const hop = outgoing[0];
    if (hop.nodeId !== sourceIdentity.nodeId || hop.databaseId !== sourceIdentity.databaseId) {
      return { status: "rejected", reason: "identity-mismatch" };
    }
    if (visited.has(hop.to.key)) return { status: "rejected", reason: "cycle-detected" };
    visited.add(hop.to.key);
    hops.push({ from: hop.from.slug, to: hop.to.slug, observedAt: hop.observedAt });
    cursor = hop.to.key;
    if (hops.length > 20) return { status: "rejected", reason: "cycle-detected" };
  }

  if (Array.isArray(sourceIdentity.previousRepositories) && sourceIdentity.previousRepositories.length > 0) {
    const prevKeys = new Set(sourceIdentity.previousRepositories.map((entry) => parseGitHubSlug(entry)?.key).filter(Boolean));
    const expectedPrev = sameSlug
      ? hops.map((hop) => parseGitHubSlug(hop.from)?.key).filter((k) => k && k !== to.key)
      : [from.key];
    if (!expectedPrev.length || !expectedPrev.every((k) => prevKeys.has(k))) {
      return { status: "rejected", reason: "identity-mismatch" };
    }
  }

  const ownerChanged = hops.some((hop) => {
    const a = hop.from.split("/")[0].toLowerCase();
    const b = hop.to.split("/")[0].toLowerCase();
    return a !== b;
  });

  return {
    status: "verified-ledger",
    kind: ownerChanged ? "cross-owner-transfer" : "same-owner-rename",
    pluginId,
    fromRepository: from.url,
    toRepository: to.url,
    nodeId: sourceIdentity.nodeId,
    databaseId: sourceIdentity.databaseId,
    hops,
    ownerChanged,
    sameOwner: !ownerChanged
  };
}

// Authenticated GitHub REST verification (points 5-6) for captureEvidence / recheck-reviews.
// Uses redirect: "error" so HTTP redirects alone are never treated as migration proof.
export async function verifyMigrationWithGitHub(ledgerResult, {
  reviewRevision = null,
  currentRevision = null,
  now = new Date(),
  fetchImpl = fetch,
  token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
} = {}) {
  const checkedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  if (ledgerResult?.status !== "verified-ledger") {
    return { verified: false, reason: ledgerResult?.reason ?? "unverified-ledger", checkedAt };
  }
  const to = parseGitHubSlug(ledgerResult.toRepository);
  if (!to) return { verified: false, reason: "invalid-repository", checkedAt };
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "OmaPicks-evidence",
    ...(token ? { authorization: `Bearer ${token}` } : {})
  };
  const apiGet = async (apiPath) => {
    const response = await fetchImpl(`https://api.github.com${apiPath}`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`GitHub REST ${apiPath} returned HTTP ${response.status}`);
    return response.json();
  };
  try {
    const meta = await apiGet(`/repos/${encodeURIComponent(to.owner)}/${encodeURIComponent(to.repo)}`);
    if (String(meta?.full_name ?? "").toLowerCase() !== to.key ||
        meta?.node_id !== ledgerResult.nodeId ||
        meta?.id !== ledgerResult.databaseId) {
      return {
        verified: false,
        reason: "github-identity-mismatch",
        kind: ledgerResult.kind,
        fromRepository: ledgerResult.fromRepository,
        toRepository: ledgerResult.toRepository,
        nodeId: ledgerResult.nodeId,
        databaseId: ledgerResult.databaseId,
        ownerChanged: ledgerResult.ownerChanged,
        checkedAt
      };
    }
    if (typeof reviewRevision !== "string" || !FULL_SHA.test(reviewRevision) ||
        typeof currentRevision !== "string" || !FULL_SHA.test(currentRevision)) {
      return {
        verified: false,
        reason: "invalid-commit-revision",
        kind: ledgerResult.kind,
        fromRepository: ledgerResult.fromRepository,
        toRepository: ledgerResult.toRepository,
        nodeId: ledgerResult.nodeId,
        databaseId: ledgerResult.databaseId,
        ownerChanged: ledgerResult.ownerChanged,
        checkedAt
      };
    }
    const commitsToCheck = [...new Set([reviewRevision.toLowerCase(), currentRevision.toLowerCase()])];
    for (const sha of commitsToCheck) {
      const commit = await apiGet(`/repos/${encodeURIComponent(to.owner)}/${encodeURIComponent(to.repo)}/commits/${sha}`);
      if (String(commit?.sha ?? "").toLowerCase() !== sha.toLowerCase()) {
        return { verified: false, reason: "commit-mismatch", kind: ledgerResult.kind, fromRepository: ledgerResult.fromRepository, toRepository: ledgerResult.toRepository, nodeId: ledgerResult.nodeId, databaseId: ledgerResult.databaseId, ownerChanged: ledgerResult.ownerChanged, checkedAt };
      }
    }
    return {
      verified: true,
      reason: null,
      kind: ledgerResult.kind,
      fromRepository: ledgerResult.fromRepository,
      toRepository: ledgerResult.toRepository,
      nodeId: ledgerResult.nodeId,
      databaseId: ledgerResult.databaseId,
      hops: ledgerResult.hops,
      ownerChanged: ledgerResult.ownerChanged,
      sameOwner: ledgerResult.sameOwner,
      checkedAt
    };
  } catch (error) {
    return {
      verified: false,
      reason: error.message,
      kind: ledgerResult.kind,
      fromRepository: ledgerResult.fromRepository,
      toRepository: ledgerResult.toRepository,
      nodeId: ledgerResult.nodeId,
      databaseId: ledgerResult.databaseId,
      ownerChanged: ledgerResult.ownerChanged,
      checkedAt
    };
  }
}
