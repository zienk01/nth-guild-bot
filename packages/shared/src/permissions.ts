import type { MemberTier } from './types.js';

export interface ResolveMemberTierInput {
  roleIds: readonly string[];
  isAdmin: boolean;
  hasManageGuild: boolean;
  guildMasterRoleId?: string | null;
  officerRoleId?: string | null;
}

const TIER_RANK: Record<MemberTier, number> = {
  MEMBER: 1,
  OFFICER: 2,
  GUILD_MASTER: 3,
};

function hasConfiguredRole(
  roleIds: readonly string[],
  configuredRoleId?: string | null,
): boolean {
  return (
    typeof configuredRoleId === 'string' &&
    configuredRoleId.length > 0 &&
    roleIds.includes(configuredRoleId)
  );
}

/**
 * Resolve a member's 3-tier RBAC level from Discord roles and server permissions.
 */
export function resolveMemberTier(input: ResolveMemberTierInput): MemberTier {
  if (input.isAdmin || hasConfiguredRole(input.roleIds, input.guildMasterRoleId)) {
    return 'GUILD_MASTER';
  }
  if (input.hasManageGuild || hasConfiguredRole(input.roleIds, input.officerRoleId)) {
    return 'OFFICER';
  }
  return 'MEMBER';
}

/**
 * Return true when an actual member tier meets or exceeds the required tier.
 */
export function hasRequiredTier(actual: MemberTier, required: MemberTier): boolean {
  return TIER_RANK[actual] >= TIER_RANK[required];
}
