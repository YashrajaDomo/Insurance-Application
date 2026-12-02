// Local seed. Claims has no seed data: policies and documents arrive via events, and claims
// are created through the API. Kept so every service has the same seed entrypoint and guard.

export async function seed(config: { NODE_ENV: string }): Promise<{ inserted: number }> {
  if (config.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
  return { inserted: 0 };
}
