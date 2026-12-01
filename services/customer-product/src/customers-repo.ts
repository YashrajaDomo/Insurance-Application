/** Customer persistence: reads rows, decrypts sensitive fields and maps them to the API shape. */
import type { FieldCipher, Queryable } from '@insurance/service-kit';
import { maskNationalId, type Address } from './domain/customer.js';

export interface Customer {
  clientId: string;
  email: string;
  fullName: string;
  phone: string | null;
  dateOfBirth: string | null;
  nationalIdMasked: string | null;
  address: Address | null;
  profileComplete: boolean;
  assignedAgentIds: string[];
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerRow {
  clientId: string;
  email: string;
  fullName: string;
  phone: string | null;
  dateOfBirthEnc: string | null;
  nationalIdEnc: string | null;
  addressEnc: string | null;
  profileComplete: boolean;
  assignedAgentIds: string[] | string | null;
  version: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Columns for `customers c`, including the agent-client relationship from the kit assignment projection. */
export const CUSTOMER_COLUMNS = `c.client_id AS "clientId", c.email, c.full_name AS "fullName", c.phone,
  c.date_of_birth_enc AS "dateOfBirthEnc", c.national_id_enc AS "nationalIdEnc", c.address_enc AS "addressEnc",
  c.profile_complete AS "profileComplete", c.version, c.created_at AS "createdAt", c.updated_at AS "updatedAt",
  COALESCE((SELECT json_agg(a.agent_id ORDER BY a.agent_id) FROM agent_assignments a
            WHERE a.client_id = c.client_id AND a.active), '[]'::json) AS "assignedAgentIds"`;

export function toCustomer(r: CustomerRow, cipher: FieldCipher): Customer {
  const agents =
    typeof r.assignedAgentIds === 'string'
      ? (JSON.parse(r.assignedAgentIds) as string[])
      : (r.assignedAgentIds ?? []);
  const addressJson = cipher.decryptNullable(r.addressEnc);
  return {
    clientId: r.clientId,
    email: r.email,
    fullName: r.fullName,
    phone: r.phone,
    dateOfBirth: cipher.decryptNullable(r.dateOfBirthEnc),
    nationalIdMasked: maskNationalId(cipher.decryptNullable(r.nationalIdEnc)),
    address: addressJson ? (JSON.parse(addressJson) as Address) : null,
    profileComplete: r.profileComplete,
    assignedAgentIds: agents,
    version: Number(r.version),
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(r.updatedAt).toISOString(),
  };
}

export async function findCustomerRow(
  db: Queryable,
  clientId: string,
  forUpdate = false,
): Promise<CustomerRow | undefined> {
  const rows = await db.query<CustomerRow>(
    `SELECT ${CUSTOMER_COLUMNS} FROM customers c WHERE c.client_id = $1${forUpdate ? ' FOR UPDATE OF c' : ''}`,
    [clientId],
  );
  return rows[0];
}
