export interface DeviceIdentity {
  readonly deviceId?: string;
  readonly label?: string;
}

export interface StoredDeviceProfile<T> {
  readonly key: string;
  readonly deviceId: string;
  readonly label: string;
  readonly updatedAtMs: number;
  readonly override: T;
}

const PSEUDO_DEVICE_IDS = new Set(["", "default", "communications"]);
const GENERIC_LABEL_RE = /^(camera|microphone|speaker|audio|video)\s+\d+$/i;

export function normalizeDeviceLabel(label: string | undefined): string {
  return label ? label.trim().toLowerCase().replace(/\s+/g, " ") : "";
}

export function isMeaningfulDeviceLabel(label: string | undefined): boolean {
  const norm = normalizeDeviceLabel(label);
  return norm.length > 0 && !GENERIC_LABEL_RE.test(norm);
}

export function buildDeviceProfileKey(identity: DeviceIdentity): string | null {
  const id = identity.deviceId?.trim();
  if (id && !PSEUDO_DEVICE_IDS.has(id.toLowerCase())) return `id:${id}`;
  if (isMeaningfulDeviceLabel(identity.label)) return `label:${normalizeDeviceLabel(identity.label)}`;
  return null;
}

/**
 * Resolves a saved device profile: exact `deviceId` match first, then falls back to an
 * unambiguous single hardware-label match (recovering preferences across USB port replugs
 * without conflating two identical cameras that have separate saved profiles).
 */
export function findMatchingDeviceProfile<T>(profiles: ReadonlyMap<string, StoredDeviceProfile<T>>, identity: DeviceIdentity): StoredDeviceProfile<T> | null {
  const directKey = buildDeviceProfileKey(identity);
  if (directKey) {
    const direct = profiles.get(directKey);
    if (direct) return direct;
  }

  if (isMeaningfulDeviceLabel(identity.label)) {
    const targetNorm = normalizeDeviceLabel(identity.label);
    let match: StoredDeviceProfile<T> | null = null;
    for (const profile of profiles.values()) {
      if (normalizeDeviceLabel(profile.label) === targetNorm) {
        // Ambiguous (multiple distinct identical hardware units already saved) -> do not guess
        if (match) return null;
        match = profile;
      }
    }
    return match;
  }

  return null;
}
