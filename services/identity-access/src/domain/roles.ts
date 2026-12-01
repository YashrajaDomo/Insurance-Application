// Static role -> permission matrix from docs/domain-model.md (served by GET /v1/roles).
import type { Role } from './user-rules.js';

type Scope = 'public' | 'self' | 'own' | 'assigned_clients' | 'all';

export const ROLE_MATRIX: {
  role: Role;
  description: string;
  permissions: { capability: string; scope: Scope }[];
}[] = [
  {
    role: 'client',
    description: 'Policyholder; acts only on their own resources.',
    permissions: [
      { capability: 'register', scope: 'public' },
      { capability: 'profile.read_update', scope: 'self' },
      { capability: 'products.browse_active', scope: 'all' },
      { capability: 'quotes.create_update', scope: 'self' },
      { capability: 'quotes.convert', scope: 'self' },
      { capability: 'policies.submit', scope: 'self' },
      { capability: 'policies.cancel', scope: 'self' },
      { capability: 'claims.submit_update_evidence', scope: 'self' },
      { capability: 'invoices.pay', scope: 'self' },
      { capability: 'invoices_payments.view', scope: 'self' },
      { capability: 'notifications.manage', scope: 'own' },
      { capability: 'documents.upload_read', scope: 'self' },
    ],
  },
  {
    role: 'agent',
    description: 'Acts on behalf of assigned clients only; never moves client money.',
    permissions: [
      { capability: 'profile.read_update', scope: 'assigned_clients' },
      { capability: 'products.browse_active', scope: 'all' },
      { capability: 'quotes.create_update', scope: 'assigned_clients' },
      { capability: 'quotes.convert', scope: 'assigned_clients' },
      { capability: 'policies.submit', scope: 'assigned_clients' },
      { capability: 'policies.cancel', scope: 'assigned_clients' },
      { capability: 'claims.submit_update_evidence', scope: 'assigned_clients' },
      { capability: 'claims.add_note', scope: 'assigned_clients' },
      { capability: 'invoices_payments.view', scope: 'assigned_clients' },
      { capability: 'notifications.manage', scope: 'own' },
      { capability: 'documents.upload_read', scope: 'assigned_clients' },
    ],
  },
  {
    role: 'admin',
    description: 'Manages configuration, decisions and accounts; every admin mutation is audited.',
    permissions: [
      { capability: 'profile.read_update', scope: 'all' },
      { capability: 'products.browse_all', scope: 'all' },
      { capability: 'products.manage', scope: 'all' },
      { capability: 'quotes.create_update', scope: 'all' },
      { capability: 'quotes.convert', scope: 'all' },
      { capability: 'policies.submit', scope: 'all' },
      { capability: 'policies.approve_reject', scope: 'all' },
      { capability: 'policies.cancel', scope: 'all' },
      { capability: 'underwriting_rules.manage', scope: 'all' },
      { capability: 'claims.submit_update_evidence', scope: 'all' },
      { capability: 'claims.add_note', scope: 'all' },
      { capability: 'claims.assign_decide', scope: 'all' },
      { capability: 'invoices_payments.view', scope: 'all' },
      { capability: 'refunds.create', scope: 'all' },
      { capability: 'notifications.manage', scope: 'own' },
      { capability: 'notifications.templates_settings', scope: 'all' },
      { capability: 'documents.upload_read', scope: 'all' },
      { capability: 'users.manage_roles_status_assignments', scope: 'all' },
      { capability: 'audit_logs.read', scope: 'all' },
      { capability: 'security_events.read', scope: 'all' },
    ],
  },
];
