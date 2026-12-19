import type { Account } from "../../shared/types";
import { SecurityGroupManager } from "./SecurityGroupManager";
import type { SecurityTestTargetHost } from "./SecurityLocalTestDialog";
import {
  createLightFirewallAdapter,
  createOracleSecurityGroupAdapter,
  createSecurityGroupAdapter,
  createVultrFirewallAdapter,
} from "./securityAdapter";

type DialogProps = {
  account: Account;
  targetHosts?: SecurityTestTargetHost[];
  targetHostsByGroup?: Record<string, SecurityTestTargetHost[]>;
  onClose: () => void;
  onConfirm: (message: string) => Promise<boolean>;
  onNotice: (message: string) => void;
};
type ServerProps = DialogProps & { regionId: string; instanceId: string; initialSecurityGroupId?: string };

export function SecurityGroupDialog(props: ServerProps) {
  const { account, regionId, instanceId, initialSecurityGroupId } = props;
  return (
    <SecurityGroupManager
      {...props}
      resourceKey={`${account.id}:${regionId}:${instanceId}:${initialSecurityGroupId || ""}`}
      adapter={createSecurityGroupAdapter({ account, regionId, instanceId, initialSecurityGroupId })}
    />
  );
}

export function LightFirewallDialog(props: ServerProps) {
  const { account, regionId, instanceId } = props;
  return (
    <SecurityGroupManager
      {...props}
      resourceKey={`${account.id}:${regionId}:${instanceId}:light`}
      adapter={createLightFirewallAdapter({ account, regionId, instanceId })}
    />
  );
}

export function OracleSecurityGroupDialog(props: ServerProps & { compartmentId: string }) {
  const { account, regionId, instanceId, compartmentId } = props;
  return (
    <SecurityGroupManager
      {...props}
      resourceKey={`${account.id}:${regionId}:${instanceId}:oci-nsg`}
      adapter={createOracleSecurityGroupAdapter({ account, regionId, instanceId, compartmentId })}
    />
  );
}

export function VultrFirewallDialog(props: DialogProps & { firewallGroupId: string }) {
  const { account, firewallGroupId } = props;
  return (
    <SecurityGroupManager
      {...props}
      resourceKey={`${account.id}:${firewallGroupId}:vultr`}
      adapter={createVultrFirewallAdapter({ account, firewallGroupId })}
    />
  );
}
