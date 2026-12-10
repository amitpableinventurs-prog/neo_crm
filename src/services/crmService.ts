import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type Unsubscribe,
} from '../lib/db/firestore';
import { getDownloadURL, ref, uploadBytes } from '../lib/db/storage';
import { auth, db, handleFirestoreError, OperationType, storage } from '../lib/firebase';
import { isSandboxToolsEnabled } from '../lib/runtimeEnv';
import {
  APEX_LOGO_URL,
  clampString,
  createInviteId,
  DEFAULT_BRAND_ACCENT,
  DEFAULT_BRAND_PRIMARY,
  DEFAULT_CURRENCY,
  DEFAULT_PIPELINE_STAGES,
  DEFAULT_TIMEZONE,
  deriveLeadStatusFromStage,
  generateDocId,
  getExpectedDealValue,
  getLeadTemperature,
  isSafeLogoUrl,
  isValidEmail,
  isValidHexColor,
  LEAD_TEMPERATURE_META,
  normalizeLeadTemperature,
  normalizePhoneForDuplicate,
  sanitizeId,
  sanitizeIntegrationLogMessage,
  sanitizeUid,
  validateAndResizeBrandImage,
  VERDANT_LOGO_URL,
} from '../lib/validation';
import {
  checkFollowUpChannelPermission,
  DEFAULT_CRM_TIMEZONE,
  findDuplicateOpenFollowUp,
  getCompanyAutomationIntervals,
  getEarliestPendingFollowUpDueAt,
  getFollowUpTypeLabel,
  getPendingFollowUpsToCloseOnTerminalLead,
  normalizeDueAtToIsoUtc,
  planAssignmentFollowUp,
  planTemperatureChangeAutomation,
} from '../lib/pipelineAutomation';
import { invalidateDashboardCache } from './dashboardService';
import type {
  AllowedImageMime,
  AuditTargetType,
  BrandingAssets,
  CapturedExternalLeadPayload,
  CapturedMetaLeadPayload,
  Company,
  CompanyAuditLog,
  CompanyAuditTargetType,
  CompanyInvite,
  CompanyMember,
  CompanyStatus,
  CurrencyCode,
  EmployeeWorkType,
  FollowUp,
  FollowUpPriority,
  FollowUpStatus,
  FollowUpType,
  GoogleAdsConnectionStatus,
  GoogleAdsFieldMapping,
  GoogleAdsIntegrationConfig,
  ImportAssignmentMode,
  ImportDuplicateMode,
  ImportFileFormat,
  ImportHistoryRecord,
  InAppNotification,
  IntegrationEventLog,
  IntegrationEventStatus,
  IntegrationEventType,
  IntegrationProvider,
  InteractionChannel,
  Lead,
  LeadImportField,
  LeadInteraction,
  LeadSource,
  LeadStatus,
  LeadTemperature,
  MetaAssignmentMode,
  MetaAutomaticStrategy,
  MetaConnectionStatus,
  MetaFieldMapping,
  MetaIntegrationConfig,
  NotificationType,
  PaymentStatus,
  PlatformAuditLog,
  PreferredContactChannel,
  PublicBranding,
  SubscriptionStatus,
  WebsiteCaptureIntegrationConfig,
  WebsiteCaptureStatus,
  TenantRole,
  UserMembership,
} from '../types/crm';
import {
  buildSelectiveDuplicatePatch,
  UNASSIGNED_UID,
  type DuplicateImportRow,
  type ParsedLeadImportRow,
} from '../lib/leadImportExport';

export { UNASSIGNED_UID };

// ============================================================================
// Platform Super Admin Persistence (/platformAdmins/{uid})
// ============================================================================
export async function ensureBootstrappedSuperAdminRecord(): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email || !user.emailVerified) return;

  const uid = user.uid;
  const email = user.email.trim().toLowerCase();
  const displayName = clampString(
    user.displayName || email.split('@')[0] || 'Neonage Super Admin',
    100
  );
  const path = `platformAdmins/${uid}`;
  const adminRef = doc(db, 'platformAdmins', uid);

  try {
    const existing = await getDoc(adminRef);
    if (!existing.exists()) {
      await setDoc(adminRef, {
        uid,
        email,
        displayName,
        active: true,
        createdAt: serverTimestamp(),
      });
    } else if (existing.data()?.active !== true) {
      await updateDoc(adminRef, {
        displayName,
        active: true,
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ============================================================================
// Platform Audit Logging (Super Admin only)
// ============================================================================
export async function logPlatformAudit(params: {
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  summary: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email) return;

  const id = generateDocId('aud');
  const path = `platformAuditLogs/${id}`;
  try {
    await setDoc(doc(db, 'platformAuditLogs', id), {
      id,
      actorUid: user.uid,
      actorEmail: user.email.toLowerCase(),
      action: clampString(params.action, 100),
      targetType: params.targetType,
      targetId: sanitizeId(params.targetId, 128),
      summary: clampString(params.summary, 400),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ============================================================================
// Company-Scoped Administrative Audit Logging (Client Admin only)
// ============================================================================
export async function logCompanyAudit(params: {
  companyId: string;
  action: string;
  targetType: CompanyAuditTargetType;
  targetId: string;
  summary: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email) return;

  const id = generateDocId('caud');
  const path = `companies/${params.companyId}/auditLogs/${id}`;
  try {
    await setDoc(doc(db, 'companies', params.companyId, 'auditLogs', id), {
      id,
      companyId: params.companyId,
      actorUid: user.uid,
      actorEmail: user.email.toLowerCase(),
      action: clampString(params.action, 100),
      targetType: params.targetType,
      targetId: sanitizeUid(params.targetId, 128),
      summary: clampString(params.summary, 400),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeCompanyAuditLogs(
  companyId: string,
  onData: (logs: CompanyAuditLog[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `companies/${companyId}/auditLogs`;
  const q = query(
    collection(db, 'companies', companyId, 'auditLogs'),
    where('companyId', '==', companyId),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as CompanyAuditLog);
      list.sort((a, b) => {
        const aTime =
          a.createdAt && typeof a.createdAt === 'object' && 'toMillis' in a.createdAt
            ? a.createdAt.toMillis()
            : 0;
        const bTime =
          b.createdAt && typeof b.createdAt === 'object' && 'toMillis' in b.createdAt
            ? b.createdAt.toMillis()
            : 0;
        return bTime - aTime;
      });
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

// ============================================================================
// Public Non-PII Branding (Company-Specific Login Screen) & Tenant Assets
// ============================================================================
export async function syncPublicBranding(params: {
  companyId: string;
  name: string;
  logoUrl: string;
  faviconUrl: string;
  brandPrimaryColor: string;
  brandAccentColor: string;
  logoBase64?: string;
  logoMime?: AllowedImageMime;
  faviconBase64?: string;
  faviconMime?: AllowedImageMime;
}): Promise<void> {
  const path = `publicBranding/${params.companyId}`;
  const payload: Record<string, unknown> = {
    companyId: params.companyId,
    name: clampString(params.name, 120),
    logoUrl: isSafeLogoUrl(params.logoUrl) ? params.logoUrl.trim() : '',
    faviconUrl: isSafeLogoUrl(params.faviconUrl) ? params.faviconUrl.trim() : '',
    brandPrimaryColor: isValidHexColor(params.brandPrimaryColor)
      ? params.brandPrimaryColor
      : DEFAULT_BRAND_PRIMARY,
    brandAccentColor: isValidHexColor(params.brandAccentColor)
      ? params.brandAccentColor
      : DEFAULT_BRAND_ACCENT,
    updatedAt: serverTimestamp(),
  };

  if (params.logoBase64 !== undefined) payload.logoBase64 = params.logoBase64;
  if (params.logoMime !== undefined) payload.logoMime = params.logoMime;
  if (params.faviconBase64 !== undefined) payload.faviconBase64 = params.faviconBase64;
  if (params.faviconMime !== undefined) payload.faviconMime = params.faviconMime;

  try {
    await setDoc(doc(db, 'publicBranding', params.companyId), payload, { merge: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchPublicBranding(companyId: string): Promise<PublicBranding | null> {
  const safeId = sanitizeId(companyId, 64);
  if (!safeId) return null;
  try {
    const snap = await getDoc(doc(db, 'publicBranding', safeId));
    return snap.exists() ? (snap.data() as PublicBranding) : null;
  } catch {
    return null;
  }
}

export function subscribeBrandingAssets(
  companyId: string,
  onData: (assets: BrandingAssets | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, 'companies', companyId, 'brandingAssets', 'default'),
    (snap) => {
      onData(snap.exists() ? (snap.data() as BrandingAssets) : null);
    },
    () => {
      onData(null);
    }
  );
}

export interface BrandImageUploadResult {
  storageMode: 'firebase_storage' | 'tenant_firestore_fallback';
  url: string;
  base64: string;
  mime: Exclude<AllowedImageMime, ''>;
  width: number;
  height: number;
  byteSize: number;
  notice?: string;
}

/**
 * Validates PNG/JPG/WebP content (<= 1 MB, magic bytes + decode), resizes via Canvas,
 * attempts tenant-scoped Firebase Storage upload, and seamlessly falls back to a
 * zero-billing tenant-scoped Firestore branding asset doc if Storage requires a Blaze upgrade.
 */
export async function uploadOrStoreBrandImage(
  companyId: string,
  file: File,
  kind: 'logo' | 'favicon',
  companySnapshot: Pick<Company, 'name' | 'logoUrl' | 'faviconUrl' | 'brandPrimaryColor' | 'brandAccentColor'>
): Promise<BrandImageUploadResult> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const processed = await validateAndResizeBrandImage(file, kind);

  // Attempt 1: Tenant-scoped Firebase Storage path
  const ext =
    processed.mime === 'image/webp' ? 'webp' : processed.mime === 'image/jpeg' ? 'jpg' : 'png';
  const storagePath = `companies/${companyId}/branding/${kind}_${Date.now()}.${ext}`;

  try {
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, processed.blob, {
      contentType: processed.mime,
      customMetadata: { companyId, uploadedBy: user.uid, assetKind: kind },
    });
    const downloadUrl = await getDownloadURL(storageRef);

    return {
      storageMode: 'firebase_storage',
      url: downloadUrl,
      base64: '',
      mime: processed.mime,
      width: processed.width,
      height: processed.height,
      byteSize: processed.byteSize,
    };
  } catch {
    // Attempt 2: Low-cost zero-billing fallback — store tiny resized bytes in tenant-scoped brandingAssets/default
    const assetRef = doc(db, 'companies', companyId, 'brandingAssets', 'default');
    const existingSnap = await getDoc(assetRef);
    const prev = existingSnap.exists() ? (existingSnap.data() as BrandingAssets) : null;

    const nextLogoBase64 = kind === 'logo' ? processed.base64 : prev?.logoBase64 || '';
    const nextLogoMime: AllowedImageMime = kind === 'logo' ? processed.mime : prev?.logoMime || '';
    const nextFaviconBase64 = kind === 'favicon' ? processed.base64 : prev?.faviconBase64 || '';
    const nextFaviconMime: AllowedImageMime =
      kind === 'favicon' ? processed.mime : prev?.faviconMime || '';

    const assetPath = `companies/${companyId}/brandingAssets/default`;
    try {
      await setDoc(assetRef, {
        companyId,
        logoBase64: nextLogoBase64,
        logoMime: nextLogoMime,
        faviconBase64: nextFaviconBase64,
        faviconMime: nextFaviconMime,
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, assetPath);
    }

    await syncPublicBranding({
      companyId,
      name: companySnapshot.name,
      logoUrl: kind === 'logo' ? '' : companySnapshot.logoUrl || '',
      faviconUrl: kind === 'favicon' ? '' : companySnapshot.faviconUrl || '',
      brandPrimaryColor: companySnapshot.brandPrimaryColor,
      brandAccentColor: companySnapshot.brandAccentColor,
      logoBase64: nextLogoBase64,
      logoMime: nextLogoMime,
      faviconBase64: nextFaviconBase64,
      faviconMime: nextFaviconMime,
    });

    await logCompanyAudit({
      companyId,
      action: kind === 'logo' ? 'LOGO_UPLOADED' : 'FAVICON_UPLOADED',
      targetType: 'branding',
      targetId: companyId,
      summary: `Uploaded resized ${kind} (${processed.width}x${processed.height}px, ${Math.max(1, Math.round(processed.byteSize / 1024))} KB) via tenant-scoped asset store.`,
    });

    return {
      storageMode: 'tenant_firestore_fallback',
      url: '',
      base64: processed.base64,
      mime: processed.mime,
      width: processed.width,
      height: processed.height,
      byteSize: processed.byteSize,
      notice:
        'The image could not be uploaded to file storage, so the resized image was saved in the tenant-scoped branding store instead.',
    };
  }
}

// ============================================================================
// Super Admin: Company Subscriptions & Real-Time Listeners
// ============================================================================
export function subscribeAllCompanies(
  onData: (companies: Company[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'companies';
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as Company);
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export function subscribePlatformAuditLogs(
  onData: (logs: PlatformAuditLog[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'platformAuditLogs';
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(60));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => d.data() as PlatformAuditLog));
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export async function createCompanyBySuperAdmin(input: {
  id?: string;
  name: string;
  industry: string;
  city: string;
  companyEmail?: string;
  companyPhone?: string;
  timezone?: string;
  currency?: CurrencyCode;
  adminEmail: string;
  adminName: string;
  maxUsers: number;
  planName: string;
  subscriptionStatus: SubscriptionStatus;
  renewalDate: string;
  subscriptionStartDate?: string;
  subscriptionExpiryDate?: string;
  subscriptionAmountInr?: number;
  paymentStatus?: PaymentStatus;
  enabledIntegrations?: IntegrationProvider[];
  brandPrimaryColor?: string;
  brandAccentColor?: string;
  logoUrl?: string;
  faviconUrl?: string;
  pipelineStages?: string[];
}): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const name = clampString(input.name, 120);
  const industry = clampString(input.industry, 80);
  const city = clampString(input.city, 80);
  const adminEmail = input.adminEmail.trim().toLowerCase();
  const adminName = clampString(input.adminName || 'Company Admin', 100);
  const companyId = input.id ? sanitizeId(input.id, 64) : sanitizeId(`comp_${name}`, 48);

  if (name.length < 2) throw new Error('Company name must be at least 2 characters.');
  if (industry.length < 2) throw new Error('Industry must be at least 2 characters.');
  if (city.length < 2) throw new Error('City / region must be at least 2 characters.');
  if (!isValidEmail(adminEmail)) throw new Error('Enter a valid administrator email address.');

  const primary = isValidHexColor(input.brandPrimaryColor || '')
    ? (input.brandPrimaryColor as string)
    : DEFAULT_BRAND_PRIMARY;
  const accent = isValidHexColor(input.brandAccentColor || '')
    ? (input.brandAccentColor as string)
    : DEFAULT_BRAND_ACCENT;
  const logoUrl = isSafeLogoUrl(input.logoUrl || '') ? (input.logoUrl || '').trim() : '';
  const faviconUrl = isSafeLogoUrl(input.faviconUrl || '') ? (input.faviconUrl || '').trim() : logoUrl;
  const maxUsers = Math.min(500, Math.max(1, Math.round(Number(input.maxUsers) || 10)));
  const stages =
    input.pipelineStages && input.pipelineStages.length >= 2
      ? input.pipelineStages.slice(0, 12).map((s) => clampString(s, 60))
      : DEFAULT_PIPELINE_STAGES;

  const todayYmd = new Date().toISOString().slice(0, 10);
  const expiryDate = clampString(input.subscriptionExpiryDate || input.renewalDate || '2027-03-31', 32);
  const startDate = clampString(input.subscriptionStartDate || todayYmd, 32);
  const amountInr = Math.max(0, Math.min(100000000, Math.round(Number(input.subscriptionAmountInr || 0))));
  const paymentStatus: PaymentStatus =
    input.paymentStatus || (input.subscriptionStatus === 'trial' ? 'trial' : 'paid');
  const enabledIntegrations = Array.isArray(input.enabledIntegrations)
    ? input.enabledIntegrations.slice(0, 10)
    : (['website_capture'] as IntegrationProvider[]);
  const initialStatus: CompanyStatus =
    input.subscriptionStatus === 'suspended' ? 'suspended' : 'active';

  const companyPath = `companies/${companyId}`;
  try {
    await setDoc(doc(db, 'companies', companyId), {
      id: companyId,
      name,
      industry,
      city,
      companyEmail: clampString(input.companyEmail || adminEmail, 160),
      companyPhone: clampString(input.companyPhone || '', 32),
      timezone: clampString(input.timezone || DEFAULT_TIMEZONE, 64),
      currency: input.currency || DEFAULT_CURRENCY,
      logoUrl,
      faviconUrl,
      brandPrimaryColor: primary,
      brandAccentColor: accent,
      status: initialStatus,
      subscriptionStatus: input.subscriptionStatus,
      planName:
        clampString(input.planName || 'Growth Annual', 60).length >= 2
          ? clampString(input.planName || 'Growth Annual', 60)
          : 'Growth Annual',
      renewalDate: expiryDate,
      subscriptionStartDate: startDate,
      subscriptionExpiryDate: expiryDate,
      subscriptionAmountInr: amountInr,
      paymentStatus,
      enabledIntegrations,
      maxUsers,
      activeUserCount: 0,
      leadCount: 0,
      pipelineStages: stages,
      adminEmail,
      adminName,
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, companyPath);
  }

  // Sync non-PII public branding for company-specific login screen
  await syncPublicBranding({
    companyId,
    name,
    logoUrl,
    faviconUrl,
    brandPrimaryColor: primary,
    brandAccentColor: accent,
  });

  // Create pre-authorized invitation for the Company Administrator
  await createCompanyInvite({
    companyId,
    email: adminEmail,
    displayName: adminName,
    designation: 'Client Administrator',
    role: 'client_admin',
    logToCompanyAudit: false,
  });

  await logPlatformAudit({
    action: 'COMPANY_CREATED',
    targetType: 'company',
    targetId: companyId,
    summary: `Created tenant ${name} (${industry}, ${city}) · plan=${input.planName || 'Growth Annual'}, status=${input.subscriptionStatus}, maxUsers=${maxUsers}, admin=${adminEmail}.`,
  });

  return companyId;
}

export async function updateCompanyGovernance(
  companyId: string,
  updates: {
    name?: string;
    industry?: string;
    city?: string;
    companyEmail?: string;
    companyPhone?: string;
    status?: CompanyStatus;
    subscriptionStatus?: SubscriptionStatus;
    maxUsers?: number;
    planName?: string;
    renewalDate?: string;
    subscriptionStartDate?: string;
    subscriptionExpiryDate?: string;
    subscriptionAmountInr?: number;
    paymentStatus?: PaymentStatus;
    enabledIntegrations?: IntegrationProvider[];
    workforceModuleEnabled?: boolean;
    suspensionReason?: string;
    suspendedAt?: string;
    adminEmail?: string;
    adminName?: string;
  }
): Promise<void> {
  const path = `companies/${companyId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (updates.name !== undefined && updates.name.trim().length >= 2) {
    payload.name = clampString(updates.name, 120);
  }
  if (updates.industry !== undefined && updates.industry.trim().length >= 2) {
    payload.industry = clampString(updates.industry, 80);
  }
  if (updates.city !== undefined && updates.city.trim().length >= 2) {
    payload.city = clampString(updates.city, 80);
  }
  if (updates.companyEmail !== undefined) {
    payload.companyEmail = clampString(updates.companyEmail, 160);
  }
  if (updates.companyPhone !== undefined) {
    payload.companyPhone = clampString(updates.companyPhone, 32);
  }
  if (updates.status) payload.status = updates.status;
  if (updates.subscriptionStatus) payload.subscriptionStatus = updates.subscriptionStatus;
  if (updates.maxUsers !== undefined && Number.isFinite(Number(updates.maxUsers))) {
    payload.maxUsers = Math.min(500, Math.max(1, Math.round(Number(updates.maxUsers))));
  }
  if (updates.planName !== undefined && updates.planName.trim().length >= 2) {
    payload.planName = clampString(updates.planName, 60);
  }
  if (updates.subscriptionStartDate !== undefined) {
    payload.subscriptionStartDate = clampString(updates.subscriptionStartDate, 32);
  }
  if (updates.subscriptionExpiryDate !== undefined) {
    const exp = clampString(updates.subscriptionExpiryDate, 32);
    payload.subscriptionExpiryDate = exp;
    payload.renewalDate = exp;
  } else if (updates.renewalDate !== undefined) {
    const exp = clampString(updates.renewalDate, 32);
    payload.renewalDate = exp;
    payload.subscriptionExpiryDate = exp;
  }
  if (updates.subscriptionAmountInr !== undefined) {
    payload.subscriptionAmountInr = Math.max(
      0,
      Math.min(100000000, Math.round(Number(updates.subscriptionAmountInr) || 0))
    );
  }
  if (updates.paymentStatus !== undefined) {
    payload.paymentStatus = updates.paymentStatus;
  }
  if (updates.enabledIntegrations !== undefined) {
    payload.enabledIntegrations = updates.enabledIntegrations.slice(0, 10);
  }
  if (updates.workforceModuleEnabled !== undefined) {
    payload.workforceModuleEnabled = Boolean(updates.workforceModuleEnabled);
  }
  if (updates.suspensionReason !== undefined) {
    payload.suspensionReason = clampString(updates.suspensionReason, 300);
  }
  if (updates.suspendedAt !== undefined) {
    payload.suspendedAt = clampString(updates.suspendedAt, 40);
  }
  if (updates.adminEmail !== undefined && isValidEmail(updates.adminEmail)) {
    payload.adminEmail = updates.adminEmail.trim().toLowerCase();
  }
  if (updates.adminName !== undefined) {
    payload.adminName = clampString(updates.adminName, 100);
  }

  try {
    await updateDoc(doc(db, 'companies', companyId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  const action =
    updates.status === 'suspended'
      ? 'COMPANY_SUSPENDED'
      : updates.status === 'active' && updates.suspensionReason === ''
      ? 'COMPANY_REACTIVATED'
      : updates.status
      ? `COMPANY_${updates.status.toUpperCase()}`
      : 'COMMERCIAL_UPDATED';

  const detailNote =
    updates.status === 'suspended'
      ? `Suspended ${companyId} (data preserved; Client Admin export enabled).${updates.suspensionReason ? ` Reason: ${updates.suspensionReason}` : ''}`
      : updates.status === 'active' && updates.suspensionReason === ''
      ? `Reactivated ${companyId} with status=${updates.subscriptionStatus || 'active'}.`
      : `Updated commercial settings for ${companyId}: ${Object.keys(updates).join(', ')}.`;

  await logPlatformAudit({
    action,
    targetType: updates.subscriptionStatus || updates.paymentStatus ? 'subscription' : 'company',
    targetId: companyId,
    summary: detailNote,
  });
}

export async function assignCompanyAdminBySuperAdmin(params: {
  companyId: string;
  adminEmail: string;
  adminName: string;
}): Promise<void> {
  const email = params.adminEmail.trim().toLowerCase();
  if (!isValidEmail(email)) throw new Error('Enter a valid administrator email.');

  await updateCompanyGovernance(params.companyId, { adminEmail: email });
  await createCompanyInvite({
    companyId: params.companyId,
    email,
    displayName: clampString(params.adminName || 'Client Administrator', 100),
    designation: 'Client Administrator',
    role: 'client_admin',
    logToCompanyAudit: false,
  });

  await logPlatformAudit({
    action: 'ADMIN_ASSIGNED',
    targetType: 'member',
    targetId: params.companyId,
    summary: `Assigned ${email} as Client Administrator for ${params.companyId}.`,
  });
}

export async function assignSelfToCompanyForTesting(params: {
  targetCompanyId: string;
  role: TenantRole;
  previousCompanyId?: string | null;
}): Promise<void> {
  if (!isSandboxToolsEnabled()) {
    throw new Error(
      'Direct QA workspace switching is disabled in production to keep Super Admin accounts separate from client workspaces.'
    );
  }
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Authentication required.');

  const uid = user.uid;
  const email = user.email.toLowerCase();
  const displayName = clampString(user.displayName || email.split('@')[0], 100);
  const todayStr = new Date().toISOString().slice(0, 10);

  if (params.previousCompanyId && params.previousCompanyId !== params.targetCompanyId) {
    const oldMemberRef = doc(db, 'companies', params.previousCompanyId, 'members', uid);
    try {
      const oldSnap = await getDoc(oldMemberRef);
      if (oldSnap.exists()) {
        await updateDoc(oldMemberRef, {
          status: 'inactive',
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.UPDATE,
        `companies/${params.previousCompanyId}/members/${uid}`
      );
    }
  }

  const targetMemberRef = doc(db, 'companies', params.targetCompanyId, 'members', uid);
  try {
    const memberSnap = await getDoc(targetMemberRef);
    if (memberSnap.exists()) {
      await updateDoc(targetMemberRef, {
        uid,
        displayName,
        role: params.role,
        status: 'active',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(targetMemberRef, {
        id: uid,
        companyId: params.targetCompanyId,
        uid,
        email,
        displayName,
        designation:
          params.role === 'client_admin'
            ? 'Client Administrator'
            : params.role === 'sales_manager'
              ? 'Sales Manager'
              : 'Sales Executive',
        phone: '+91 98200 00001',
        joiningDate: todayStr,
        role: params.role,
        status: 'active',
        createdByUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      `companies/${params.targetCompanyId}/members/${uid}`
    );
  }

  const membershipRef = doc(db, 'userMemberships', uid);
  try {
    const memSnap = await getDoc(membershipRef);
    if (memSnap.exists()) {
      await updateDoc(membershipRef, {
        companyId: params.targetCompanyId,
        role: params.role,
        status: 'active',
        displayName,
        inviteId: 'super_admin_direct',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(membershipRef, {
        uid,
        email,
        displayName,
        companyId: params.targetCompanyId,
        role: params.role,
        status: 'active',
        inviteId: 'super_admin_direct',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `userMemberships/${uid}`);
  }

  await logPlatformAudit({
    action: 'TEST_MEMBERSHIP_ASSIGNED',
    targetType: 'security',
    targetId: params.targetCompanyId,
    summary: `Assigned ${email} to ${params.targetCompanyId} as ${params.role} for tenant workspace access.`,
  });
}

export async function provisionTwoFictionalCompanies(): Promise<void> {
  if (!isSandboxToolsEnabled()) {
    throw new Error(
      'Synthetic demonstration company provisioning is disabled in production. Use a separate staging environment for testing.'
    );
  }
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  // 1. Company A: Apex Motors India
  const apexId = 'comp_apex_motors';
  const apexRef = doc(db, 'companies', apexId);
  const apexSnap = await getDoc(apexRef);
  if (!apexSnap.exists()) {
    await createCompanyBySuperAdmin({
      id: apexId,
      name: 'Apex Motors India',
      industry: 'Automobile Dealership',
      city: 'Pune, Maharashtra',
      companyEmail: 'sales@apexmotors.in',
      companyPhone: '+91 20 6712 8800',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      adminEmail: 'vikram.deshmukh@apexmotors.in',
      adminName: 'Vikram Deshmukh',
      maxUsers: 15,
      planName: 'Enterprise Dealership',
      subscriptionStatus: 'active',
      renewalDate: '2027-06-30',
      brandPrimaryColor: '#142A48',
      brandAccentColor: '#D4AF37',
      logoUrl: APEX_LOGO_URL,
      faviconUrl: APEX_LOGO_URL,
      pipelineStages: [
        'Showroom Inquiry',
        'Test Drive Scheduled',
        'Finance & Valuation',
        'Booking Confirmed',
        'Vehicle Delivered',
      ],
    });

    const apexRoster: Array<{
      id: string;
      email: string;
      displayName: string;
      designation: string;
      phone: string;
      joiningDate: string;
      role: TenantRole;
    }> = [
      {
        id: 'mem_apex_mgr_rohan',
        email: 'rohan.kulkarni@apexmotors.in',
        displayName: 'Rohan Kulkarni',
        designation: 'Showroom Sales Manager',
        phone: '+91 98230 41201',
        joiningDate: '2025-04-14',
        role: 'sales_manager',
      },
      {
        id: 'mem_apex_exec_ananya',
        email: 'ananya.patil@apexmotors.in',
        displayName: 'Ananya Patil',
        designation: 'Senior Sales Executive',
        phone: '+91 98230 41202',
        joiningDate: '2025-08-01',
        role: 'sales_executive',
      },
      {
        id: 'mem_apex_exec_siddharth',
        email: 'siddharth.joshi@apexmotors.in',
        displayName: 'Siddharth Joshi',
        designation: 'EV & Fleet Executive',
        phone: '+91 98230 41203',
        joiningDate: '2026-01-12',
        role: 'sales_executive',
      },
    ];

    for (const m of apexRoster) {
      await setDoc(doc(db, 'companies', apexId, 'members', m.id), {
        id: m.id,
        companyId: apexId,
        uid: m.id,
        email: m.email,
        displayName: m.displayName,
        designation: m.designation,
        phone: m.phone,
        joiningDate: m.joiningDate,
        role: m.role,
        status: 'active',
        createdByUid: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await updateDoc(apexRef, {
      activeUserCount: apexRoster.length,
      updatedAt: serverTimestamp(),
    });
  } else {
    // Ensure publicBranding is synced for pre-existing Apex Motors India
    const existing = apexSnap.data() as Company;
    await syncPublicBranding({
      companyId: apexId,
      name: existing.name,
      logoUrl: existing.logoUrl,
      faviconUrl: existing.faviconUrl || existing.logoUrl,
      brandPrimaryColor: existing.brandPrimaryColor,
      brandAccentColor: existing.brandAccentColor,
    });
  }

  // 2. Company B: Verdant Health Clinics
  const verdantId = 'comp_verdant_clinics';
  const verdantRef = doc(db, 'companies', verdantId);
  const verdantSnap = await getDoc(verdantRef);
  if (!verdantSnap.exists()) {
    await createCompanyBySuperAdmin({
      id: verdantId,
      name: 'Verdant Health Clinics',
      industry: 'Specialty Clinics',
      city: 'Bengaluru, Karnataka',
      companyEmail: 'care@verdantclinics.in',
      companyPhone: '+91 80 4128 5500',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      adminEmail: 'dr.kavita.nair@verdantclinics.in',
      adminName: 'Dr. Kavita Nair',
      maxUsers: 12,
      planName: 'Growth Clinical',
      subscriptionStatus: 'active',
      renewalDate: '2027-08-15',
      brandPrimaryColor: '#143D36',
      brandAccentColor: '#C9A227',
      logoUrl: VERDANT_LOGO_URL,
      faviconUrl: VERDANT_LOGO_URL,
      pipelineStages: [
        'Patient Inquiry',
        'Consultation Booked',
        'Diagnostic Review',
        'Treatment Plan Sent',
        'Enrolled',
      ],
    });

    const verdantRoster: Array<{
      id: string;
      email: string;
      displayName: string;
      designation: string;
      phone: string;
      joiningDate: string;
      role: TenantRole;
    }> = [
      {
        id: 'mem_verdant_mgr_meera',
        email: 'meera.iyer@verdantclinics.in',
        displayName: 'Meera Iyer',
        designation: 'Patient Relations Manager',
        phone: '+91 98450 77301',
        joiningDate: '2025-05-20',
        role: 'sales_manager',
      },
      {
        id: 'mem_verdant_exec_karthik',
        email: 'karthik.rao@verdantclinics.in',
        displayName: 'Karthik Rao',
        designation: 'Care Advisor',
        phone: '+91 98450 77302',
        joiningDate: '2026-02-03',
        role: 'sales_executive',
      },
    ];

    for (const m of verdantRoster) {
      await setDoc(doc(db, 'companies', verdantId, 'members', m.id), {
        id: m.id,
        companyId: verdantId,
        uid: m.id,
        email: m.email,
        displayName: m.displayName,
        designation: m.designation,
        phone: m.phone,
        joiningDate: m.joiningDate,
        role: m.role,
        status: 'active',
        createdByUid: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await updateDoc(verdantRef, {
      activeUserCount: verdantRoster.length,
      updatedAt: serverTimestamp(),
    });
  } else {
    const existing = verdantSnap.data() as Company;
    await syncPublicBranding({
      companyId: verdantId,
      name: existing.name,
      logoUrl: existing.logoUrl,
      faviconUrl: existing.faviconUrl || existing.logoUrl,
      brandPrimaryColor: existing.brandPrimaryColor,
      brandAccentColor: existing.brandAccentColor,
    });
  }
}

// ============================================================================
// Invitations & Atomic Invite Claim (Zero passwords stored)
// ============================================================================
export async function ensureClientAdminMemberDoc(
  companyId: string,
  membership: UserMembership
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email || membership.role !== 'client_admin' || membership.status !== 'active') {
    return;
  }
  try {
    const memberRef = doc(db, 'companies', companyId, 'members', user.uid);
    const snap = await getDoc(memberRef);
    if (snap.exists()) return;

    await setDoc(memberRef, {
      id: user.uid,
      companyId,
      uid: user.uid,
      email: user.email.toLowerCase(),
      displayName: clampString(membership.displayName || user.displayName || user.email.split('@')[0], 100),
      designation: 'Client Administrator',
      phone: '',
      joiningDate: new Date().toISOString().slice(0, 10),
      role: 'client_admin',
      status: 'active',
      employeeWorkType: 'office_sales',
      branchName: 'Head Office',
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking sync helper
  }
}

export async function createCompanyInvite(params: {
  companyId: string;
  companyName?: string;
  email: string;
  displayName: string;
  designation?: string;
  phone?: string;
  joiningDate?: string;
  role: TenantRole;
  employeeWorkType?: EmployeeWorkType;
  employeeCode?: string;
  reportingManagerUid?: string;
  reportingManagerName?: string;
  teamId?: string;
  teamName?: string;
  branchName?: string;
  logToCompanyAudit?: boolean;
}): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const email = params.email.trim().toLowerCase();
  if (!isValidEmail(email)) throw new Error('Valid employee email is required.');

  const inviteId = createInviteId(params.companyId, email);
  const path = `companyInvites/${inviteId}`;
  const inviteRef = doc(db, 'companyInvites', inviteId);
  const joiningDate = clampString(params.joiningDate || new Date().toISOString().slice(0, 10), 32);
  const displayName = clampString(params.displayName || email.split('@')[0], 100);
  const designation = clampString(params.designation || '', 80);
  const phone = clampString(params.phone || '', 32);
  const companyName = clampString(params.companyName || '', 120);
  const employeeWorkType: EmployeeWorkType = params.employeeWorkType || 'office_sales';
  const employeeCode = clampString(params.employeeCode || '', 40);
  const reportingManagerUid = clampString(params.reportingManagerUid || '', 128);
  const reportingManagerName = clampString(params.reportingManagerName || '', 100);
  const teamId = clampString(params.teamId || '', 128);
  const teamName = clampString(params.teamName || '', 80);
  const branchName = clampString(params.branchName || 'Head Office', 80);

  let existingSnap = null;
  try {
    existingSnap = await getDoc(inviteRef);
  } catch {
    existingSnap = null;
  }

  try {
    if (existingSnap && existingSnap.exists()) {
      await updateDoc(inviteRef, {
        displayName,
        designation,
        phone,
        joiningDate,
        companyName,
        role: params.role,
        employeeWorkType,
        employeeCode,
        reportingManagerUid,
        reportingManagerName,
        teamId,
        teamName,
        branchName,
        status: 'pending',
        claimedByUid: '',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(inviteRef, {
        inviteId,
        email,
        displayName,
        designation,
        phone,
        joiningDate,
        companyId: params.companyId,
        companyName,
        role: params.role,
        employeeWorkType,
        employeeCode,
        reportingManagerUid,
        reportingManagerName,
        teamId,
        teamName,
        branchName,
        status: 'pending',
        invitedByUid: user.uid,
        claimedByUid: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(
      error,
      existingSnap && existingSnap.exists() ? OperationType.UPDATE : OperationType.CREATE,
      path
    );
  }

  if (params.logToCompanyAudit !== false) {
    try {
      await logCompanyAudit({
        companyId: params.companyId,
        action: 'EMPLOYEE_INVITED',
        targetType: 'invite',
        targetId: inviteId,
        summary: `Invited ${email} (${displayName}) as ${params.role}${teamName ? ` in team ${teamName}` : ''} with joining date ${joiningDate}.`,
      });
    } catch {
      // Non-blocking audit log so invite success is always preserved
    }
  }

  return inviteId;
}

export async function findPendingInvitesForEmail(email: string): Promise<CompanyInvite[]> {
  const normalized = email.trim().toLowerCase();
  const path = 'companyInvites';
  try {
    // Single-field equality query avoids any composite index requirement on (email, status)
    const q = query(
      collection(db, 'companyInvites'),
      where('email', '==', normalized),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data() as CompanyInvite)
      .filter((inv) => inv.status === 'pending');
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function claimCompanyInvite(invite: CompanyInvite): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Authentication required.');

  const uid = user.uid;
  const email = user.email.toLowerCase();
  const displayName = clampString(invite.displayName || user.displayName || email.split('@')[0], 100);
  const joiningDate = clampString(invite.joiningDate || new Date().toISOString().slice(0, 10), 32);

  const membershipRef = doc(db, 'userMemberships', uid);
  const memberRef = doc(db, 'companies', invite.companyId, 'members', uid);

  const [existingMembershipSnap, existingMemberSnap] = await Promise.all([
    getDoc(membershipRef).catch(() => null),
    getDoc(memberRef).catch(() => null),
  ]);

  const batch = writeBatch(db);

  batch.update(doc(db, 'companyInvites', invite.inviteId), {
    status: 'claimed',
    claimedByUid: uid,
    updatedAt: serverTimestamp(),
  });

  if (existingMembershipSnap && existingMembershipSnap.exists()) {
    batch.update(membershipRef, {
      displayName,
      companyId: invite.companyId,
      role: invite.role,
      status: 'active',
      inviteId: invite.inviteId,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(membershipRef, {
      uid,
      email,
      displayName,
      companyId: invite.companyId,
      role: invite.role,
      status: 'active',
      inviteId: invite.inviteId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const workforceFields: Record<string, unknown> = {
    designation: clampString(invite.designation || '', 80),
    phone: clampString(invite.phone || '', 32),
    joiningDate,
    role: invite.role,
    status: 'active',
    employeeWorkType: invite.employeeWorkType || 'office_sales',
    employeeCode: clampString(invite.employeeCode || '', 40),
    reportingManagerUid: clampString(invite.reportingManagerUid || '', 128),
    reportingManagerName: clampString(invite.reportingManagerName || '', 100),
    teamId: clampString(invite.teamId || '', 128),
    teamName: clampString(invite.teamName || '', 80),
    branchName: clampString(invite.branchName || 'Head Office', 80),
  };

  if (existingMemberSnap && existingMemberSnap.exists()) {
    batch.update(memberRef, {
      uid,
      displayName,
      ...workforceFields,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(memberRef, {
      id: uid,
      companyId: invite.companyId,
      uid,
      email,
      displayName,
      ...workforceFields,
      createdByUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // Count the newly activated seat on the company record (shown in the Super Admin console).
  const wasActiveMember =
    Boolean(existingMemberSnap && existingMemberSnap.exists()) &&
    existingMemberSnap?.data()?.status === 'active';
  if (!wasActiveMember) {
    const companySnap = await getDoc(doc(db, 'companies', invite.companyId)).catch(() => null);
    if (companySnap && companySnap.exists()) {
      const currentActive = Math.max(0, Math.round(Number(companySnap.data()?.activeUserCount) || 0));
      batch.update(doc(db, 'companies', invite.companyId), {
        activeUserCount: Math.min(500, currentActive + 1),
        updatedAt: serverTimestamp(),
      });
    }
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `companyInvites/${invite.inviteId}`);
  }
}

export async function revokeCompanyInvite(
  companyId: string,
  inviteId: string,
  inviteEmail?: string
): Promise<void> {
  const path = `companyInvites/${inviteId}`;
  try {
    await updateDoc(doc(db, 'companyInvites', inviteId), {
      status: 'revoked',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  await logCompanyAudit({
    companyId,
    action: 'INVITE_REVOKED',
    targetType: 'invite',
    targetId: inviteId,
    summary: `Revoked pending employee invitation${inviteEmail ? ` for ${inviteEmail}` : ''}.`,
  });
}

// ============================================================================
// Tenant Workspace Subscriptions (Strictly Tenant- & Role-Scoped)
// ============================================================================
export function subscribeCompanyDoc(
  companyId: string,
  onData: (company: Company | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `companies/${companyId}`;
  return onSnapshot(
    doc(db, 'companies', companyId),
    (snap) => {
      onData(snap.exists() ? (snap.data() as Company) : null);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export function subscribeCompanyMembers(
  companyId: string,
  onData: (members: CompanyMember[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `companies/${companyId}/members`;
  const q = query(
    collection(db, 'companies', companyId, 'members'),
    where('companyId', '==', companyId),
    limit(200)
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => d.data() as CompanyMember));
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export function subscribeCompanyInvites(
  companyId: string,
  onData: (invites: CompanyInvite[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'companyInvites';
  const q = query(
    collection(db, 'companyInvites'),
    where('companyId', '==', companyId),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => d.data() as CompanyInvite));
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export function subscribeCompanyLeads(
  companyId: string,
  role: TenantRole,
  uid: string,
  onData: (leads: Lead[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `companies/${companyId}/leads`;
  const base = collection(db, 'companies', companyId, 'leads');
  const q =
    role === 'sales_executive'
      ? query(
          base,
          where('companyId', '==', companyId),
          where('assignedToUid', '==', uid),
          limit(300)
        )
      : query(base, where('companyId', '==', companyId), limit(500));

  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs.map((d) => d.data() as Lead);
      rows.sort((a, b) => {
        const aTime =
          a.updatedAt && typeof a.updatedAt === 'object' && 'toMillis' in a.updatedAt
            ? a.updatedAt.toMillis()
            : 0;
        const bTime =
          b.updatedAt && typeof b.updatedAt === 'object' && 'toMillis' in b.updatedAt
            ? b.updatedAt.toMillis()
            : 0;
        return bTime - aTime;
      });
      onData(rows);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export function subscribeCompanyFollowUps(
  companyId: string,
  role: TenantRole,
  uid: string,
  onData: (items: FollowUp[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `companies/${companyId}/followups`;
  const base = collection(db, 'companies', companyId, 'followups');
  const q =
    role === 'sales_executive'
      ? query(
          base,
          where('companyId', '==', companyId),
          where('assignedToUid', '==', uid),
          limit(200)
        )
      : query(base, where('companyId', '==', companyId), limit(300));

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as FollowUp);
      list.sort((a, b) => (a.dueAt || '').localeCompare(b.dueAt || ''));
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

/**
 * Bounded one-time fetch of tenant- and role-scoped leads (avoids continuous full-collection
 * listeners when users browse Dashboard or Settings).
 */
export async function fetchCompanyLeadsOnce(
  companyId: string,
  role: TenantRole,
  uid: string,
  maxDocs = 500
): Promise<Lead[]> {
  const path = `companies/${companyId}/leads`;
  const base = collection(db, 'companies', companyId, 'leads');
  const safeLimit = Math.min(2000, Math.max(50, maxDocs));
  const q =
    role === 'sales_executive'
      ? query(
          base,
          where('companyId', '==', companyId),
          where('assignedToUid', '==', uid),
          limit(safeLimit)
        )
      : query(base, where('companyId', '==', companyId), limit(safeLimit));

  try {
    const snap = await getDocs(q);
    const rows = snap.docs.map((d) => d.data() as Lead);
    rows.sort((a, b) => {
      const aTime =
        a.updatedAt && typeof a.updatedAt === 'object' && 'toMillis' in a.updatedAt
          ? a.updatedAt.toMillis()
          : 0;
      const bTime =
        b.updatedAt && typeof b.updatedAt === 'object' && 'toMillis' in b.updatedAt
          ? b.updatedAt.toMillis()
          : 0;
      return bTime - aTime;
    });
    return rows;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Bounded one-time fetch of tenant- and role-scoped follow-ups (avoids continuous listeners).
 */
export async function fetchCompanyFollowUpsOnce(
  companyId: string,
  role: TenantRole,
  uid: string,
  maxDocs = 300
): Promise<FollowUp[]> {
  const path = `companies/${companyId}/followups`;
  const base = collection(db, 'companies', companyId, 'followups');
  const safeLimit = Math.min(500, Math.max(50, maxDocs));
  const q =
    role === 'sales_executive'
      ? query(
          base,
          where('companyId', '==', companyId),
          where('assignedToUid', '==', uid),
          limit(safeLimit)
        )
      : query(base, where('companyId', '==', companyId), limit(safeLimit));

  try {
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => d.data() as FollowUp);
    list.sort((a, b) => (a.dueAt || '').localeCompare(b.dueAt || ''));
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

/**
 * Fetches recipient-scoped in-app notifications once on workspace open/refresh (zero timers).
 */
export async function fetchCompanyNotificationsOnce(
  companyId: string,
  uid: string,
  maxDocs = 40
): Promise<InAppNotification[]> {
  const path = `companies/${companyId}/notifications`;
  const base = collection(db, 'companies', companyId, 'notifications');
  const safeLimit = Math.min(100, Math.max(10, maxDocs));
  const q = query(
    base,
    where('companyId', '==', companyId),
    where('recipientUid', '==', uid),
    limit(safeLimit)
  );
  try {
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => d.data() as InAppNotification);
    list.sort((a, b) => {
      const aTime =
        a.createdAt && typeof a.createdAt === 'object' && 'toMillis' in a.createdAt
          ? a.createdAt.toMillis()
          : 0;
      const bTime =
        b.createdAt && typeof b.createdAt === 'object' && 'toMillis' in b.createdAt
          ? b.createdAt.toMillis()
          : 0;
      return bTime - aTime;
    });
    return list;
  } catch {
    // Non-blocking fallback so a missing index or restricted state never crashes workspace
    return [];
  }
}

export async function createInAppNotification(params: {
  companyId: string;
  recipientUid: string;
  type: NotificationType;
  title: string;
  message: string;
  priority: FollowUpPriority;
  leadId: string;
  leadName: string;
  followUpId?: string;
  dedupeKey?: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const recipientUid = sanitizeUid(params.recipientUid, 128);
  if (!recipientUid || recipientUid === UNASSIGNED_UID) return;

  const id = generateDocId('ntf');
  try {
    await setDoc(doc(db, 'companies', params.companyId, 'notifications', id), {
      id,
      companyId: params.companyId,
      recipientUid,
      type: params.type,
      title: clampString(params.title, 140),
      message: clampString(params.message, 500),
      priority: params.priority,
      leadId: clampString(params.leadId, 128),
      leadName: clampString(params.leadName, 120),
      followUpId: clampString(params.followUpId || '', 128),
      isRead: false,
      readAt: '',
      dedupeKey: clampString(params.dedupeKey || '', 160),
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking notification failure must never break lead/follow-up saves
  }
}

export async function markNotificationRead(
  companyId: string,
  notificationId: string
): Promise<void> {
  const path = `companies/${companyId}/notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'companies', companyId, 'notifications', notificationId), {
      isRead: true,
      readAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markAllNotificationsRead(
  companyId: string,
  notifications: InAppNotification[]
): Promise<void> {
  const unread = notifications.filter((n) => !n.isRead);
  if (unread.length === 0) return;
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  for (const n of unread.slice(0, 100)) {
    batch.update(doc(db, 'companies', companyId, 'notifications', n.id), {
      isRead: true,
      readAt: nowIso,
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `companies/${companyId}/notifications`);
  }
}

export function subscribeLeadInteractions(
  companyId: string,
  leadId: string,
  role: TenantRole,
  uid: string,
  onData: (items: LeadInteraction[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `companies/${companyId}/interactions`;
  const base = collection(db, 'companies', companyId, 'interactions');
  const q =
    role === 'sales_executive'
      ? query(
          base,
          where('companyId', '==', companyId),
          where('leadId', '==', leadId),
          where('leadAssigneeUid', '==', uid),
          limit(100)
        )
      : query(
          base,
          where('companyId', '==', companyId),
          where('leadId', '==', leadId),
          limit(100)
        );

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as LeadInteraction);
      list.sort((a, b) => {
        const aTime =
          a.createdAt && typeof a.createdAt === 'object' && 'toMillis' in a.createdAt
            ? a.createdAt.toMillis()
            : 0;
        const bTime =
          b.createdAt && typeof b.createdAt === 'object' && 'toMillis' in b.createdAt
            ? b.createdAt.toMillis()
            : 0;
        return bTime - aTime;
      });
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

// ============================================================================
// Tenant Mutations: Leads, Paginated Queries, Bulk Actions, Activity Timeline
// ============================================================================
export interface PaginatedLeadsResult {
  leads: Lead[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
  usedFallback: boolean;
}

/**
 * Fetches tenant- and role-scoped leads from Firestore using cursor pagination.
 * Gracefully falls back if a composite index is not yet deployed in the project.
 */
export async function fetchPaginatedLeads(params: {
  companyId: string;
  role: TenantRole;
  uid: string;
  pageSize: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  orderField?: 'updatedAt' | 'createdAt';
  orderDirection?: 'asc' | 'desc';
}): Promise<PaginatedLeadsResult> {
  const path = `companies/${params.companyId}/leads`;
  const base = collection(db, 'companies', params.companyId, 'leads');
  const safeLimit = Math.min(100, Math.max(5, params.pageSize));
  const field = params.orderField || 'updatedAt';
  const dir = params.orderDirection || 'desc';

  const constraints: QueryConstraint[] = [where('companyId', '==', params.companyId)];
  if (params.role === 'sales_executive') {
    constraints.push(where('assignedToUid', '==', params.uid));
  }
  constraints.push(orderBy(field, dir));
  if (params.cursor) {
    constraints.push(startAfter(params.cursor));
  }
  constraints.push(limit(safeLimit + 1));

  try {
    const snap = await getDocs(query(base, ...constraints));
    const hasMore = snap.docs.length > safeLimit;
    const pageDocs = hasMore ? snap.docs.slice(0, safeLimit) : snap.docs;
    return {
      leads: pageDocs.map((d) => d.data() as Lead),
      nextCursor: pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null,
      hasMore,
      usedFallback: false,
    };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    const msg = (err as { message?: string })?.message || '';
    if (code === 'failed-precondition' || msg.toLowerCase().includes('index')) {
      // Composite index not yet active — perform bounded tenant-scoped read fallback
      const fallbackConstraints: QueryConstraint[] = [where('companyId', '==', params.companyId)];
      if (params.role === 'sales_executive') {
        fallbackConstraints.push(where('assignedToUid', '==', params.uid));
      }
      fallbackConstraints.push(limit(300));
      try {
        const snap = await getDocs(query(base, ...fallbackConstraints));
        const rows = snap.docs.map((d) => d.data() as Lead);
        return {
          leads: rows,
          nextCursor: null,
          hasMore: false,
          usedFallback: true,
        };
      } catch (fallbackErr) {
        handleFirestoreError(fallbackErr, OperationType.LIST, path);
      }
    }
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

/**
 * Checks tenant-scoped Firestore leads for matching normalized phone or email before saving.
 */
export async function checkLeadDuplicatesInFirestore(params: {
  companyId: string;
  role: TenantRole;
  uid: string;
  phone?: string;
  alternatePhone?: string;
  email?: string;
  excludeLeadId?: string;
}): Promise<Lead[]> {
  const base = collection(db, 'companies', params.companyId, 'leads');
  const normPhones = Array.from(
    new Set(
      [
        normalizePhoneForDuplicate(params.phone || ''),
        normalizePhoneForDuplicate(params.alternatePhone || ''),
      ].filter(Boolean)
    )
  );
  const normEmail = (params.email || '').trim().toLowerCase();
  const matched = new Map<string, Lead>();

  const runSafeQuery = async (field: string, value: string) => {
    try {
      const constraints: QueryConstraint[] = [
        where('companyId', '==', params.companyId),
        where(field, '==', value),
      ];
      if (params.role === 'sales_executive') {
        constraints.push(where('assignedToUid', '==', params.uid));
      }
      constraints.push(limit(10));
      const snap = await getDocs(query(base, ...constraints));
      for (const d of snap.docs) {
        const lead = d.data() as Lead;
        if (!params.excludeLeadId || lead.id !== params.excludeLeadId) {
          matched.set(lead.id, lead);
        }
      }
    } catch {
      // Fall back silently to in-memory duplicate check if composite index is pending
    }
  };

  for (const p of normPhones) {
    await runSafeQuery('phoneNormalized', p);
  }
  if (normEmail) {
    await runSafeQuery('emailNormalized', normEmail);
  }

  return Array.from(matched.values());
}

async function appendLeadActivity(params: {
  companyId: string;
  leadId: string;
  leadAssigneeUid: string;
  summary: string;
  outcome?: string;
  authorName?: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const id = generateDocId('act');
  try {
    await setDoc(doc(db, 'companies', params.companyId, 'interactions', id), {
      id,
      companyId: params.companyId,
      leadId: params.leadId,
      leadAssigneeUid: sanitizeUid(params.leadAssigneeUid, 128),
      channel: 'activity',
      summary: clampString(params.summary, 2000),
      outcome: clampString(params.outcome || 'Activity', 120),
      authorUid: user.uid,
      authorName: clampString(params.authorName || user.displayName || 'Team Member', 100),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking activity log failure should never break primary lead mutation
  }
}

async function fetchPendingFollowUpsForLeadSafe(
  companyId: string,
  leadId: string,
  role?: TenantRole,
  fallbackFollowUps?: FollowUp[]
): Promise<FollowUp[]> {
  if (fallbackFollowUps) {
    return fallbackFollowUps.filter((f) => f.leadId === leadId && f.status === 'pending');
  }
  const user = auth.currentUser;
  if (!user) return [];
  try {
    const base = collection(db, 'companies', companyId, 'followups');
    const constraints: QueryConstraint[] = [
      where('companyId', '==', companyId),
      where('leadId', '==', leadId),
      where('status', '==', 'pending'),
    ];
    if (role === 'sales_executive') {
      constraints.push(where('assignedToUid', '==', user.uid));
    }
    constraints.push(limit(50));
    const snap = await getDocs(query(base, ...constraints));
    return snap.docs.map((d) => d.data() as FollowUp);
  } catch {
    // Fallback without composite index: fetch role-scoped follow-ups and filter in memory
    try {
      const all = await fetchCompanyFollowUpsOnce(
        companyId,
        role || 'sales_executive',
        user.uid,
        300
      );
      return all.filter((f) => f.leadId === leadId && f.status === 'pending');
    } catch {
      return [];
    }
  }
}

export interface CreateLeadInput {
  fullName: string;
  companyOrOrg?: string;
  email?: string;
  phone?: string;
  alternatePhone?: string;
  city?: string;
  productInterest?: string;
  source: LeadSource;
  campaignName?: string;
  stage: string;
  temperature?: LeadTemperature;
  lead_temperature?: LeadTemperature;
  dealValueInr?: number;
  expectedDealValue?: number;
  convertedDealValue?: number;
  assignedToUid: string;
  assignedToName: string;
  nextFollowUpAt?: string;
  lastContactedAt?: string;
  notesSummary?: string;
  lostReason?: string;
  status?: LeadStatus;
  optOutCall?: boolean;
  optOutWhatsApp?: boolean;
  optOutEmail?: boolean;
  doNotContact?: boolean;
  preferredChannel?: PreferredContactChannel;
  followUpDateAgreed?: boolean;
  metaLeadId?: string;
  metaPageId?: string;
  metaFormId?: string;
  metaFormName?: string;
  metaAdId?: string;
  metaAdName?: string;
  metaCampaignId?: string;
  metaPlatform?: 'facebook' | 'instagram' | 'unknown';
  googleLeadId?: string;
  googleFormId?: string;
  googleCampaignId?: string;
  googleAdGroupId?: string;
  googleCreativeId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  gclid?: string;
  consentGiven?: boolean;
  consentText?: string;
  actorName?: string;
  company?: Company;
  skipAutoFollowUp?: boolean;
}

export async function createLead(
  companyId: string,
  currentLeadCount: number,
  input: CreateLeadInput
): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const id = generateDocId('lead');
  const path = `companies/${companyId}/leads/${id}`;
  const fullName = clampString(input.fullName, 120);
  if (fullName.length < 2) throw new Error('Customer name must be at least 2 characters.');

  const timezone = input.company?.timezone || DEFAULT_CRM_TIMEZONE;
  // Default all newly created leads to 'unclassified' unless a valid temperature is explicitly supplied
  const resolvedTemp = normalizeLeadTemperature(input.lead_temperature ?? input.temperature);
  const expectedValue = Math.max(
    0,
    Math.min(1000000000, Number(input.expectedDealValue ?? input.dealValueInr ?? 0) || 0)
  );
  const convertedValue = Math.max(
    0,
    Math.min(1000000000, Number(input.convertedDealValue ?? 0) || 0)
  );
  const stage = clampString(input.stage || DEFAULT_PIPELINE_STAGES[0], 60);
  const resolvedStatus = input.status || deriveLeadStatusFromStage(stage, 'open');
  const phone = clampString(input.phone || '', 32);
  const email = clampString(input.email || '', 160);
  const assignedToUid = sanitizeUid(input.assignedToUid || user.uid, 128);
  const assignedToName = clampString(input.assignedToName || user.displayName || 'Sales Rep', 100);
  const normalizedNextFollowUp = input.nextFollowUpAt
    ? normalizeDueAtToIsoUtc(input.nextFollowUpAt, timezone) || clampString(input.nextFollowUpAt, 40)
    : '';

  const leadDocPayload: Record<string, unknown> = {
    id,
    companyId,
    fullName,
    companyOrOrg: clampString(input.companyOrOrg || '', 120),
    email,
    phone,
    alternatePhone: clampString(input.alternatePhone || '', 32),
    city: clampString(input.city || '', 80),
    productInterest: clampString(input.productInterest || '', 160),
    source: input.source,
    campaignName: clampString(input.campaignName || '', 120),
    stage,
    lead_temperature: resolvedTemp,
    temperature: resolvedTemp,
    expectedDealValue: expectedValue,
    convertedDealValue: convertedValue,
    dealValueInr: expectedValue,
    assignedToUid,
    assignedToName,
    nextFollowUpAt: clampString(normalizedNextFollowUp, 40),
    lastContactedAt: clampString(
      input.lastContactedAt ? normalizeDueAtToIsoUtc(input.lastContactedAt, timezone) || input.lastContactedAt : '',
      40
    ),
    notesSummary: clampString(input.notesSummary || '', 1000),
    lostReason: clampString(input.lostReason || '', 300),
    status: resolvedStatus,
    isArchived: false,
    archivedAt: '',
    phoneNormalized: normalizePhoneForDuplicate(phone),
    emailNormalized: email.trim().toLowerCase(),
    optOutCall: Boolean(input.optOutCall),
    optOutWhatsApp: Boolean(input.optOutWhatsApp),
    optOutEmail: Boolean(input.optOutEmail),
    doNotContact: Boolean(input.doNotContact),
    preferredChannel: input.preferredChannel || ('any' as PreferredContactChannel),
    followUpDateAgreed: Boolean(input.followUpDateAgreed),
    createdByUid: user.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (input.metaLeadId) leadDocPayload.metaLeadId = clampString(input.metaLeadId, 128);
  if (input.metaPageId) leadDocPayload.metaPageId = clampString(input.metaPageId, 64);
  if (input.metaFormId) leadDocPayload.metaFormId = clampString(input.metaFormId, 64);
  if (input.metaFormName) leadDocPayload.metaFormName = clampString(input.metaFormName, 160);
  if (input.metaAdId) leadDocPayload.metaAdId = clampString(input.metaAdId, 64);
  if (input.metaAdName) leadDocPayload.metaAdName = clampString(input.metaAdName, 160);
  if (input.metaCampaignId) leadDocPayload.metaCampaignId = clampString(input.metaCampaignId, 64);
  if (input.metaPlatform) leadDocPayload.metaPlatform = input.metaPlatform;
  if (input.googleLeadId) leadDocPayload.googleLeadId = clampString(input.googleLeadId, 128);
  if (input.googleFormId) leadDocPayload.googleFormId = clampString(input.googleFormId, 64);
  if (input.googleCampaignId) {
    leadDocPayload.googleCampaignId = clampString(input.googleCampaignId, 64);
  }
  if (input.googleAdGroupId) {
    leadDocPayload.googleAdGroupId = clampString(input.googleAdGroupId, 64);
  }
  if (input.googleCreativeId) {
    leadDocPayload.googleCreativeId = clampString(input.googleCreativeId, 64);
  }
  if (input.utmSource) leadDocPayload.utmSource = clampString(input.utmSource, 100);
  if (input.utmMedium) leadDocPayload.utmMedium = clampString(input.utmMedium, 100);
  if (input.utmCampaign) leadDocPayload.utmCampaign = clampString(input.utmCampaign, 120);
  if (input.utmContent) leadDocPayload.utmContent = clampString(input.utmContent, 120);
  if (input.utmTerm) leadDocPayload.utmTerm = clampString(input.utmTerm, 120);
  if (input.gclid) leadDocPayload.gclid = clampString(input.gclid, 150);
  if (input.consentGiven !== undefined) leadDocPayload.consentGiven = Boolean(input.consentGiven);
  if (input.consentText) leadDocPayload.consentText = clampString(input.consentText, 300);

  try {
    await setDoc(doc(db, 'companies', companyId, 'leads', id), leadDocPayload);

    try {
      const safeLeadCount = Number.isFinite(Number(currentLeadCount))
        ? Math.max(0, Math.round(Number(currentLeadCount)))
        : 0;
      await updateDoc(doc(db, 'companies', companyId), {
        leadCount: Math.min(100000, safeLeadCount + 1),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-blocking aggregate leadCount sync
    }

    await appendLeadActivity({
      companyId,
      leadId: id,
      leadAssigneeUid: assignedToUid,
      summary: `Lead created in stage "${stage}" (${LEAD_TEMPERATURE_META[resolvedTemp].label}) and assigned to ${assignedToName}.`,
      outcome: 'Lead Created',
      authorName: input.actorName || user.displayName || 'Team Member',
    });

    // Lightweight Follow-Up Automation on Lead Assignment (no duplicate, respects opt-out & agreed date)
    if (!input.skipAutoFollowUp) {
      const leadSnapshot = leadDocPayload as unknown as Lead;
      const plan = planAssignmentFollowUp({
        lead: leadSnapshot,
        existingFollowUps: [],
        company: input.company,
      });
      if (plan.shouldCreate && plan.task) {
        try {
          await createFollowUp({
            companyId,
            leadId: plan.task.leadId,
            leadName: plan.task.leadName,
            assignedToUid: plan.task.assignedToUid,
            assignedToName: plan.task.assignedToName,
            dueAt: plan.task.dueAt,
            type: plan.task.type,
            priority: plan.task.priority,
            note: plan.task.note,
            dedupeKey: plan.task.dedupeKey,
            autoGenerated: true,
            isCustomerAgreed: plan.task.isCustomerAgreed,
            leadTemperature: plan.task.leadTemperature,
            timezone,
            existingFollowUps: [],
            dedupeMode: 'skip',
          });
        } catch {
          // Non-blocking auto follow-up creation
        }
      }
    }

    // Persisted in-app notification for newly assigned executive
    if (assignedToUid !== UNASSIGNED_UID && assignedToUid !== user.uid) {
      await createInAppNotification({
        companyId,
        recipientUid: assignedToUid,
        type: resolvedTemp === 'hot' ? 'hot_lead_priority' : 'lead_assigned',
        title:
          resolvedTemp === 'hot'
            ? `New Hot Lead Assigned: ${fullName}`
            : `New Lead Assigned: ${fullName}`,
        message: `${input.actorName || user.displayName || 'Team Member'} assigned "${fullName}" (${stage}) to you.`,
        priority: resolvedTemp === 'hot' ? 'high' : 'medium',
        leadId: id,
        leadName: fullName,
        dedupeKey: `assign_${id}_${assignedToUid}`,
      });
    }

    invalidateDashboardCache(companyId);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export type UpdateLeadInput = Partial<{
  fullName: string;
  companyOrOrg: string;
  email: string;
  phone: string;
  alternatePhone: string;
  city: string;
  productInterest: string;
  source: LeadSource;
  campaignName: string;
  stage: string;
  temperature: LeadTemperature;
  lead_temperature: LeadTemperature;
  dealValueInr: number;
  expectedDealValue: number;
  convertedDealValue: number;
  assignedToUid: string;
  assignedToName: string;
  nextFollowUpAt: string;
  lastContactedAt: string;
  notesSummary: string;
  lostReason: string;
  status: LeadStatus;
  isArchived: boolean;
  archivedAt: string;
  optOutCall: boolean;
  optOutWhatsApp: boolean;
  optOutEmail: boolean;
  doNotContact: boolean;
  preferredChannel: PreferredContactChannel;
  followUpDateAgreed: boolean;
  metaLeadId: string;
  metaPageId: string;
  metaFormId: string;
  metaFormName: string;
  metaAdId: string;
  metaAdName: string;
  metaCampaignId: string;
  metaPlatform: 'facebook' | 'instagram' | 'unknown';
  googleLeadId: string;
  googleFormId: string;
  googleCampaignId: string;
  googleAdGroupId: string;
  googleCreativeId: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  utmTerm: string;
  gclid: string;
  consentGiven: boolean;
  consentText: string;
}>;

export interface UpdateLeadAutomationResult {
  cancelledFollowUps: number;
  autoFollowUpCreated: boolean;
  escalatedFollowUpId?: string;
  preservedCustomerAgreedDate?: boolean;
}

export async function updateLeadFields(
  companyId: string,
  leadId: string,
  updates: UpdateLeadInput,
  context?: {
    previousLead?: Lead;
    actorName?: string;
    skipActivityLog?: boolean;
    company?: Company;
    role?: TenantRole;
    existingFollowUps?: FollowUp[];
    members?: CompanyMember[];
    skipAutomation?: boolean;
  }
): Promise<UpdateLeadAutomationResult> {
  const path = `companies/${companyId}/leads/${leadId}`;
  const timezone = context?.company?.timezone || DEFAULT_CRM_TIMEZONE;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (updates.fullName !== undefined) payload.fullName = clampString(updates.fullName, 120);
  if (updates.companyOrOrg !== undefined)
    payload.companyOrOrg = clampString(updates.companyOrOrg, 120);
  if (updates.email !== undefined) {
    const cleanEmail = clampString(updates.email, 160);
    payload.email = cleanEmail;
    payload.emailNormalized = cleanEmail.trim().toLowerCase();
  }
  if (updates.phone !== undefined) {
    const cleanPhone = clampString(updates.phone, 32);
    payload.phone = cleanPhone;
    payload.phoneNormalized = normalizePhoneForDuplicate(cleanPhone);
  }
  if (updates.alternatePhone !== undefined) {
    payload.alternatePhone = clampString(updates.alternatePhone, 32);
  }
  if (updates.city !== undefined) payload.city = clampString(updates.city, 80);
  if (updates.productInterest !== undefined) {
    payload.productInterest = clampString(updates.productInterest, 160);
  }
  if (updates.source !== undefined) payload.source = updates.source;
  if (updates.campaignName !== undefined) {
    payload.campaignName = clampString(updates.campaignName, 120);
  }
  if (updates.stage !== undefined) {
    const cleanStage = clampString(updates.stage, 60);
    payload.stage = cleanStage;
    if (updates.status === undefined) {
      payload.status = deriveLeadStatusFromStage(cleanStage, context?.previousLead?.status || 'open');
    }
  }
  if (updates.lead_temperature !== undefined || updates.temperature !== undefined) {
    const nextTemp = normalizeLeadTemperature(updates.lead_temperature ?? updates.temperature);
    payload.lead_temperature = nextTemp;
    payload.temperature = nextTemp;
  }
  if (updates.expectedDealValue !== undefined || updates.dealValueInr !== undefined) {
    const nextVal = Math.max(
      0,
      Math.min(1000000000, Number(updates.expectedDealValue ?? updates.dealValueInr ?? 0) || 0)
    );
    payload.expectedDealValue = nextVal;
    payload.dealValueInr = nextVal;
  }
  if (updates.convertedDealValue !== undefined) {
    payload.convertedDealValue = Math.max(
      0,
      Math.min(1000000000, Number(updates.convertedDealValue) || 0)
    );
  }
  if (updates.assignedToUid !== undefined) {
    payload.assignedToUid = sanitizeUid(updates.assignedToUid, 128);
  }
  if (updates.assignedToName !== undefined) {
    payload.assignedToName = clampString(updates.assignedToName, 100);
  }
  if (updates.nextFollowUpAt !== undefined) {
    const normalized = updates.nextFollowUpAt
      ? normalizeDueAtToIsoUtc(updates.nextFollowUpAt, timezone) || clampString(updates.nextFollowUpAt, 40)
      : '';
    payload.nextFollowUpAt = clampString(normalized, 40);
  }
  if (updates.lastContactedAt !== undefined) {
    payload.lastContactedAt = clampString(
      updates.lastContactedAt
        ? normalizeDueAtToIsoUtc(updates.lastContactedAt, timezone) || updates.lastContactedAt
        : '',
      40
    );
  }
  if (updates.notesSummary !== undefined) {
    payload.notesSummary = clampString(updates.notesSummary, 1000);
  }
  if (updates.lostReason !== undefined) {
    payload.lostReason = clampString(updates.lostReason, 300);
  }
  if (updates.status !== undefined) payload.status = updates.status;
  if (updates.isArchived !== undefined) payload.isArchived = updates.isArchived;
  if (updates.archivedAt !== undefined) payload.archivedAt = clampString(updates.archivedAt, 40);
  if (updates.optOutCall !== undefined) payload.optOutCall = Boolean(updates.optOutCall);
  if (updates.optOutWhatsApp !== undefined) payload.optOutWhatsApp = Boolean(updates.optOutWhatsApp);
  if (updates.optOutEmail !== undefined) payload.optOutEmail = Boolean(updates.optOutEmail);
  if (updates.doNotContact !== undefined) payload.doNotContact = Boolean(updates.doNotContact);
  if (updates.preferredChannel !== undefined) payload.preferredChannel = updates.preferredChannel;
  if (updates.followUpDateAgreed !== undefined) {
    payload.followUpDateAgreed = Boolean(updates.followUpDateAgreed);
  }
  if (updates.metaLeadId !== undefined) payload.metaLeadId = clampString(updates.metaLeadId, 128);
  if (updates.metaPageId !== undefined) payload.metaPageId = clampString(updates.metaPageId, 64);
  if (updates.metaFormId !== undefined) payload.metaFormId = clampString(updates.metaFormId, 64);
  if (updates.metaFormName !== undefined) payload.metaFormName = clampString(updates.metaFormName, 160);
  if (updates.metaAdId !== undefined) payload.metaAdId = clampString(updates.metaAdId, 64);
  if (updates.metaAdName !== undefined) payload.metaAdName = clampString(updates.metaAdName, 160);
  if (updates.metaCampaignId !== undefined) {
    payload.metaCampaignId = clampString(updates.metaCampaignId, 64);
  }
  if (updates.metaPlatform !== undefined) payload.metaPlatform = updates.metaPlatform;
  if (updates.googleLeadId !== undefined) {
    payload.googleLeadId = clampString(updates.googleLeadId, 128);
  }
  if (updates.googleFormId !== undefined) {
    payload.googleFormId = clampString(updates.googleFormId, 64);
  }
  if (updates.googleCampaignId !== undefined) {
    payload.googleCampaignId = clampString(updates.googleCampaignId, 64);
  }
  if (updates.googleAdGroupId !== undefined) {
    payload.googleAdGroupId = clampString(updates.googleAdGroupId, 64);
  }
  if (updates.googleCreativeId !== undefined) {
    payload.googleCreativeId = clampString(updates.googleCreativeId, 64);
  }
  if (updates.utmSource !== undefined) payload.utmSource = clampString(updates.utmSource, 100);
  if (updates.utmMedium !== undefined) payload.utmMedium = clampString(updates.utmMedium, 100);
  if (updates.utmCampaign !== undefined) {
    payload.utmCampaign = clampString(updates.utmCampaign, 120);
  }
  if (updates.utmContent !== undefined) payload.utmContent = clampString(updates.utmContent, 120);
  if (updates.utmTerm !== undefined) payload.utmTerm = clampString(updates.utmTerm, 120);
  if (updates.gclid !== undefined) payload.gclid = clampString(updates.gclid, 150);
  if (updates.consentGiven !== undefined) payload.consentGiven = Boolean(updates.consentGiven);
  if (updates.consentText !== undefined) {
    payload.consentText = clampString(updates.consentText, 300);
  }

  // Ensure convertedDealValue is populated on 'won' transitions so Firestore sum() aggregates stay exact
  const effectiveStatus = (payload.status as LeadStatus | undefined) ?? context?.previousLead?.status;
  if (
    effectiveStatus === 'won' &&
    updates.convertedDealValue === undefined &&
    context?.previousLead &&
    !(Number(context.previousLead.convertedDealValue) > 0)
  ) {
    const fallbackVal =
      (payload.expectedDealValue as number | undefined) ?? getExpectedDealValue(context.previousLead);
    if (fallbackVal > 0) {
      payload.convertedDealValue = fallbackVal;
    }
  }

  const transitionedToTerminal =
    (effectiveStatus === 'won' || effectiveStatus === 'lost') &&
    (!context?.previousLead || context.previousLead.status === 'open');

  if (transitionedToTerminal && updates.nextFollowUpAt === undefined) {
    payload.nextFollowUpAt = '';
  }

  try {
    await updateDoc(doc(db, 'companies', companyId, 'leads', leadId), payload);
    invalidateDashboardCache(companyId);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  const result: UpdateLeadAutomationResult = {
    cancelledFollowUps: 0,
    autoFollowUpCreated: false,
  };

  // Append descriptive activity timeline entry when context is available
  if (!context?.skipActivityLog && context?.previousLead) {
    const prev = context.previousLead;
    const changes: string[] = [];
    if (updates.stage && updates.stage !== prev.stage) {
      changes.push(`Stage changed from "${prev.stage}" to "${updates.stage}"`);
    }
    const requestedTemp = updates.lead_temperature ?? updates.temperature;
    if (requestedTemp && requestedTemp !== getLeadTemperature(prev)) {
      changes.push(
        `Temperature changed from ${LEAD_TEMPERATURE_META[getLeadTemperature(prev)].label} to ${LEAD_TEMPERATURE_META[requestedTemp].label}`
      );
    }
    if (updates.assignedToUid && updates.assignedToUid !== prev.assignedToUid) {
      changes.push(
        `Reassigned from ${prev.assignedToName} to ${updates.assignedToName || updates.assignedToUid}`
      );
    }
    if (updates.isArchived !== undefined && updates.isArchived !== Boolean(prev.isArchived)) {
      changes.push(updates.isArchived ? 'Lead archived' : 'Lead restored to active list');
    }
    if (changes.length === 0) {
      changes.push('Lead profile details updated');
    }

    await appendLeadActivity({
      companyId,
      leadId,
      leadAssigneeUid: updates.assignedToUid || prev.assignedToUid,
      summary: `${changes.join('; ')}.`,
      outcome: 'Lead Updated',
      authorName: context.actorName,
    });
  }

  // Lightweight Follow-Up Automation Triggers (zero timers, zero paid APIs)
  if (!context?.skipAutomation && context?.previousLead) {
    const prev = context.previousLead;
    const user = auth.currentUser;
    const mergedLead: Lead = {
      ...prev,
      ...updates,
      status: effectiveStatus || prev.status,
      lead_temperature:
        (payload.lead_temperature as LeadTemperature | undefined) ?? getLeadTemperature(prev),
      temperature:
        (payload.temperature as LeadTemperature | undefined) ?? getLeadTemperature(prev),
      nextFollowUpAt:
        (payload.nextFollowUpAt as string | undefined) ?? prev.nextFollowUpAt,
      assignedToUid: (payload.assignedToUid as string | undefined) ?? prev.assignedToUid,
      assignedToName: (payload.assignedToName as string | undefined) ?? prev.assignedToName,
    };

    const pendingTasks = await fetchPendingFollowUpsForLeadSafe(
      companyId,
      leadId,
      context.role,
      context.existingFollowUps
    );

    // 1. Auto-close pending sales follow-up tasks when lead is Converted (won) or Lost (lost)
    if (transitionedToTerminal) {
      const toClose = getPendingFollowUpsToCloseOnTerminalLead(leadId, pendingTasks);
      if (toClose.length > 0) {
        const reason =
          effectiveStatus === 'won'
            ? 'Automatically closed because lead was Converted.'
            : 'Automatically closed because lead was marked Lost.';
        const batch = writeBatch(db);
        for (const task of toClose) {
          batch.update(doc(db, 'companies', companyId, 'followups', task.id), {
            status: 'cancelled',
            cancelledReason: reason,
            updatedAt: serverTimestamp(),
          });
        }
        try {
          await batch.commit();
          result.cancelledFollowUps = toClose.length;
          await appendLeadActivity({
            companyId,
            leadId,
            leadAssigneeUid: mergedLead.assignedToUid,
            summary: `Automatically closed ${toClose.length} pending sales follow-up task${toClose.length === 1 ? '' : 's'} (${effectiveStatus === 'won' ? 'Converted' : 'Lost'}).`,
            outcome: 'Follow-ups Closed',
            authorName: context.actorName,
          });
        } catch {
          // Non-blocking auto-close
        }
      }
      return result;
    }

    // 2. Reassignment automation & lead_assigned notification
    const wasReassigned =
      Boolean(updates.assignedToUid) &&
      updates.assignedToUid !== prev.assignedToUid &&
      updates.assignedToUid !== UNASSIGNED_UID;

    if (wasReassigned) {
      const assignPlan = planAssignmentFollowUp({
        lead: mergedLead,
        existingFollowUps: pendingTasks,
        company: context.company,
      });
      if (assignPlan.shouldCreate && assignPlan.task) {
        try {
          await createFollowUp({
            companyId,
            leadId: assignPlan.task.leadId,
            leadName: assignPlan.task.leadName,
            assignedToUid: assignPlan.task.assignedToUid,
            assignedToName: assignPlan.task.assignedToName,
            dueAt: assignPlan.task.dueAt,
            type: assignPlan.task.type,
            priority: assignPlan.task.priority,
            note: assignPlan.task.note,
            dedupeKey: assignPlan.task.dedupeKey,
            autoGenerated: true,
            isCustomerAgreed: assignPlan.task.isCustomerAgreed,
            leadTemperature: assignPlan.task.leadTemperature,
            timezone,
            existingFollowUps: pendingTasks,
            dedupeMode: 'skip',
            role: context.role,
          });
          result.autoFollowUpCreated = true;
        } catch {
          // Non-blocking
        }
      }

      if (user && mergedLead.assignedToUid !== user.uid) {
        await createInAppNotification({
          companyId,
          recipientUid: mergedLead.assignedToUid,
          type: 'lead_assigned',
          title: `Lead Assigned: ${mergedLead.fullName}`,
          message: `${context.actorName || user.displayName || 'Manager'} assigned "${mergedLead.fullName}" (${mergedLead.stage}) to you.`,
          priority: getLeadTemperature(mergedLead) === 'hot' ? 'high' : 'medium',
          leadId,
          leadName: mergedLead.fullName,
          dedupeKey: `reassign_${leadId}_${mergedLead.assignedToUid}`,
        });
      }
    }

    // 3. Temperature-change automation (Hot 24h high-priority / Warm 3d / Cold 7d)
    const nextTemp = updates.lead_temperature ?? updates.temperature;
    if (nextTemp && nextTemp !== getLeadTemperature(prev)) {
      const tempPlan = planTemperatureChangeAutomation({
        lead: mergedLead,
        nextTemperature: nextTemp,
        existingFollowUps: pendingTasks,
        company: context.company,
      });
      result.preservedCustomerAgreedDate = tempPlan.preservedCustomerAgreedDate;

      if (tempPlan.taskToEscalate) {
        try {
          await updateFollowUpFields(companyId, tempPlan.taskToEscalate.followUpId, {
            priority: tempPlan.taskToEscalate.nextPriority,
            leadTemperature: tempPlan.taskToEscalate.leadTemperature,
          });
          result.escalatedFollowUpId = tempPlan.taskToEscalate.followUpId;
        } catch {
          // Non-blocking
        }
      } else if (tempPlan.shouldCreateTask && tempPlan.taskToCreate && !result.autoFollowUpCreated) {
        try {
          await createFollowUp({
            companyId,
            leadId: tempPlan.taskToCreate.leadId,
            leadName: tempPlan.taskToCreate.leadName,
            assignedToUid: tempPlan.taskToCreate.assignedToUid,
            assignedToName: tempPlan.taskToCreate.assignedToName,
            dueAt: tempPlan.taskToCreate.dueAt,
            type: tempPlan.taskToCreate.type,
            priority: tempPlan.taskToCreate.priority,
            note: tempPlan.taskToCreate.note,
            dedupeKey: tempPlan.taskToCreate.dedupeKey,
            autoGenerated: true,
            isCustomerAgreed: tempPlan.taskToCreate.isCustomerAgreed,
            leadTemperature: tempPlan.taskToCreate.leadTemperature,
            timezone,
            existingFollowUps: pendingTasks,
            dedupeMode: 'skip',
            role: context.role,
          });
          result.autoFollowUpCreated = true;
        } catch {
          // Non-blocking
        }
      }

      if (tempPlan.notifyHotLead && user) {
        const recipients = new Set<string>();
        if (mergedLead.assignedToUid && mergedLead.assignedToUid !== UNASSIGNED_UID) {
          recipients.add(mergedLead.assignedToUid);
        }
        if (context.members) {
          for (const m of context.members) {
            if (
              m.status === 'active' &&
              m.uid &&
              (m.role === 'sales_manager' || m.role === 'client_admin') &&
              m.uid !== user.uid
            ) {
              recipients.add(m.uid);
            }
          }
        }
        for (const recipientUid of recipients) {
          await createInAppNotification({
            companyId,
            recipientUid,
            type: 'hot_lead_priority',
            title: `High-Priority Hot Lead: ${mergedLead.fullName}`,
            message: `Marked Hot (${tempPlan.suggestion.intervalLabel}). Assigned to ${mergedLead.assignedToName}.`,
            priority: 'high',
            leadId,
            leadName: mergedLead.fullName,
            dedupeKey: `hot_${leadId}_${recipientUid}`,
          });
        }
      }
    }
  }

  return result;
}

export async function archiveLead(
  companyId: string,
  lead: Lead,
  actorName?: string
): Promise<void> {
  await updateLeadFields(
    companyId,
    lead.id,
    { isArchived: true, archivedAt: new Date().toISOString().slice(0, 16) },
    { previousLead: lead, actorName }
  );
}

export async function restoreLead(
  companyId: string,
  lead: Lead,
  actorName?: string
): Promise<void> {
  await updateLeadFields(
    companyId,
    lead.id,
    { isArchived: false, archivedAt: '' },
    { previousLead: lead, actorName }
  );
}

export type BulkLeadAction =
  | { type: 'assign'; assignedToUid: string; assignedToName: string }
  | { type: 'temperature'; temperature: LeadTemperature }
  | { type: 'stage'; stage: string }
  | { type: 'archive'; archived: boolean };

export async function bulkUpdateLeads(
  companyId: string,
  leadsToUpdate: Lead[],
  action: BulkLeadAction,
  actorName?: string
): Promise<number> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  if (leadsToUpdate.length === 0) return 0;

  // Chunk by 150 leads (300 writes/batch: 1 lead update + 1 activity doc) to stay well under 500-op Firestore limit
  const CHUNK_SIZE = 150;
  let updatedCount = 0;

  for (let i = 0; i < leadsToUpdate.length; i += CHUNK_SIZE) {
    const chunk = leadsToUpdate.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    for (const lead of chunk) {
      const leadRef = doc(db, 'companies', companyId, 'leads', lead.id);
      const actId = generateDocId('act');
      const actRef = doc(db, 'companies', companyId, 'interactions', actId);
      let summary = '';
      let nextAssigneeUid = lead.assignedToUid;

      if (action.type === 'assign') {
        nextAssigneeUid = sanitizeUid(action.assignedToUid, 128);
        batch.update(leadRef, {
          assignedToUid: nextAssigneeUid,
          assignedToName: clampString(action.assignedToName, 100),
          updatedAt: serverTimestamp(),
        });
        summary = `Bulk reassigned from ${lead.assignedToName} to ${action.assignedToName}.`;
      } else if (action.type === 'temperature') {
        const nextTemp = normalizeLeadTemperature(action.temperature);
        batch.update(leadRef, {
          lead_temperature: nextTemp,
          temperature: nextTemp,
          updatedAt: serverTimestamp(),
        });
        summary = `Bulk temperature updated to ${LEAD_TEMPERATURE_META[nextTemp].label}.`;
      } else if (action.type === 'stage') {
        const cleanStage = clampString(action.stage, 60);
        const derivedStatus = deriveLeadStatusFromStage(cleanStage, lead.status);
        const stagePatch: Record<string, unknown> = {
          stage: cleanStage,
          status: derivedStatus,
          updatedAt: serverTimestamp(),
        };
        if (derivedStatus === 'won' && !(Number(lead.convertedDealValue) > 0)) {
          stagePatch.convertedDealValue = getExpectedDealValue(lead);
        }
        batch.update(leadRef, stagePatch);
        summary = `Bulk sales stage updated from "${lead.stage}" to "${cleanStage}".`;
      } else if (action.type === 'archive') {
        batch.update(leadRef, {
          isArchived: action.archived,
          archivedAt: action.archived ? new Date().toISOString().slice(0, 16) : '',
          updatedAt: serverTimestamp(),
        });
        summary = action.archived ? 'Bulk archived lead.' : 'Bulk restored lead.';
      }

      batch.set(actRef, {
        id: actId,
        companyId,
        leadId: lead.id,
        leadAssigneeUid: nextAssigneeUid,
        channel: 'activity',
        summary,
        outcome: 'Bulk Update',
        authorUid: user.uid,
        authorName: clampString(actorName || user.displayName || 'Team Member', 100),
        createdAt: serverTimestamp(),
      });
    }

    try {
      await batch.commit();
      updatedCount += chunk.length;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `companies/${companyId}/leads`);
    }
  }

  if (updatedCount > 0) {
    invalidateDashboardCache(companyId);
  }
  return updatedCount;
}

export async function deleteLeadByAdmin(
  companyId: string,
  leadId: string,
  currentLeadCount: number
): Promise<{ deletedFollowUps: number; deletedInteractions: number }> {
  const path = `companies/${companyId}/leads/${leadId}`;
  try {
    // Cascade-remove related follow-ups and interactions for authorized customer data erasure
    const [fuSnap, intSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'companies', companyId, 'followups'),
          where('companyId', '==', companyId),
          where('leadId', '==', leadId),
          limit(200)
        )
      ),
      getDocs(
        query(
          collection(db, 'companies', companyId, 'interactions'),
          where('companyId', '==', companyId),
          where('leadId', '==', leadId),
          limit(200)
        )
      ),
    ]);

    const batch = writeBatch(db);
    for (const d of fuSnap.docs) {
      batch.delete(d.ref);
    }
    for (const d of intSnap.docs) {
      batch.delete(d.ref);
    }
    batch.delete(doc(db, 'companies', companyId, 'leads', leadId));
    const safeLeadCount = Number.isFinite(Number(currentLeadCount))
      ? Math.max(0, Math.round(Number(currentLeadCount)))
      : 0;
    batch.update(doc(db, 'companies', companyId), {
      leadCount: Math.max(0, Math.min(100000, safeLeadCount - 1)),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    // Immutable PII-free audit log (records only leadId and counts — zero deleted PII)
    await logCompanyAudit({
      companyId,
      action: 'CUSTOMER_DATA_ERASED',
      targetType: 'privacy',
      targetId: leadId,
      summary: `Permanently erased customer record ${leadId} (${fuSnap.docs.length} follow-up(s) and ${intSnap.docs.length} interaction(s) purged).`,
    });

    invalidateDashboardCache(companyId);
    return {
      deletedFollowUps: fuSnap.docs.length,
      deletedInteractions: intSnap.docs.length,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function updateCompanyRetentionPolicy(
  companyId: string,
  policy: {
    dataRetentionDays: number;
    archivedLeadRetentionDays: number;
  }
): Promise<void> {
  const path = `companies/${companyId}`;
  const dataRetentionDays =
    Number.isFinite(policy.dataRetentionDays) && policy.dataRetentionDays > 0
      ? Math.min(3650, Math.max(30, Math.round(policy.dataRetentionDays)))
      : 0;
  const archivedLeadRetentionDays =
    Number.isFinite(policy.archivedLeadRetentionDays) && policy.archivedLeadRetentionDays > 0
      ? Math.min(3650, Math.max(30, Math.round(policy.archivedLeadRetentionDays)))
      : 0;

  try {
    await updateDoc(doc(db, 'companies', companyId), {
      dataRetentionDays,
      archivedLeadRetentionDays,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  await logCompanyAudit({
    companyId,
    action: 'DATA_RETENTION_UPDATED',
    targetType: 'privacy',
    targetId: companyId,
    summary: `Updated retention policy: active leads=${dataRetentionDays === 0 ? 'indefinite' : `${dataRetentionDays}d`}, archived leads=${archivedLeadRetentionDays === 0 ? 'indefinite' : `${archivedLeadRetentionDays}d`}.`,
  });
}

export async function logCompanyBackupExport(
  companyId: string,
  counts: { leads: number; followUps: number; members: number }
): Promise<void> {
  await logCompanyAudit({
    companyId,
    action: 'TENANT_BACKUP_EXPORTED',
    targetType: 'privacy',
    targetId: companyId,
    summary: `Exported checksum-verified JSON backup (${counts.leads} leads, ${counts.followUps} follow-ups, ${counts.members} members; zero secrets included).`,
  });
}

export async function addLeadInteraction(params: {
  companyId: string;
  leadId: string;
  leadAssigneeUid: string;
  channel: InteractionChannel;
  summary: string;
  outcome: string;
  authorName: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const id = generateDocId('int');
  const path = `companies/${params.companyId}/interactions/${id}`;
  const summary = clampString(params.summary, 2000);
  if (summary.length < 2) throw new Error('Interaction note must be at least 2 characters.');

  try {
    await setDoc(doc(db, 'companies', params.companyId, 'interactions', id), {
      id,
      companyId: params.companyId,
      leadId: params.leadId,
      leadAssigneeUid: params.leadAssigneeUid,
      channel: params.channel,
      summary,
      outcome: clampString(params.outcome, 120),
      authorUid: user.uid,
      authorName: clampString(params.authorName || user.displayName || 'Team Member', 100),
      createdAt: serverTimestamp(),
    });

    // Update lastContactedAt on the lead when customer outreach is manually logged
    if (
      params.channel === 'call' ||
      params.channel === 'whatsapp' ||
      params.channel === 'email' ||
      params.channel === 'meeting'
    ) {
      await updateDoc(doc(db, 'companies', params.companyId, 'leads', params.leadId), {
        // Full UTC ISO string: a bare "YYYY-MM-DDTHH:mm" would be read as company-local time.
        lastContactedAt: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function createFollowUp(params: {
  companyId: string;
  leadId: string;
  leadName: string;
  assignedToUid: string;
  assignedToName: string;
  dueAt: string;
  type: FollowUpType;
  priority?: FollowUpPriority;
  note: string;
  dedupeKey?: string;
  autoGenerated?: boolean;
  isCustomerAgreed?: boolean;
  leadTemperature?: LeadTemperature;
  timezone?: string;
  lead?: Lead;
  role?: TenantRole;
  existingFollowUps?: FollowUp[];
  dedupeMode?: 'error' | 'skip';
}): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const timezone = params.timezone || DEFAULT_CRM_TIMEZONE;
  const normalizedDueAt = normalizeDueAtToIsoUtc(params.dueAt, timezone);
  if (!normalizedDueAt) {
    throw new Error('Please choose a valid follow-up date and time.');
  }

  // Respect customer communication preferences & opt-outs
  if (params.lead) {
    const channelCheck = checkFollowUpChannelPermission(params.lead, params.type);
    if (!channelCheck.allowed) {
      throw new Error(channelCheck.reason || 'Customer opted out of this communication channel.');
    }
  }

  // Prevent duplicate open follow-up tasks
  const pending = await fetchPendingFollowUpsForLeadSafe(
    params.companyId,
    params.leadId,
    params.role,
    params.existingFollowUps
  );
  const duplicate = findDuplicateOpenFollowUp(
    {
      leadId: params.leadId,
      type: params.type,
      dueAt: normalizedDueAt,
      dedupeKey: params.dedupeKey,
    },
    pending,
    timezone
  );
  if (duplicate) {
    if (params.dedupeMode === 'skip') {
      return duplicate.id;
    }
    throw new Error(
      `An open ${getFollowUpTypeLabel(duplicate.type)} follow-up is already scheduled for ${params.leadName} on this date.`
    );
  }

  const id = generateDocId('fu');
  const path = `companies/${params.companyId}/followups/${id}`;
  const resolvedTemp =
    params.leadTemperature || (params.lead ? getLeadTemperature(params.lead) : 'unclassified');
  const resolvedPriority: FollowUpPriority =
    params.priority || (resolvedTemp === 'hot' ? 'high' : 'medium');

  const newDocPayload = {
    id,
    companyId: params.companyId,
    leadId: params.leadId,
    leadName: clampString(params.leadName, 120),
    assignedToUid: sanitizeUid(params.assignedToUid, 128),
    assignedToName: clampString(params.assignedToName, 100),
    dueAt: clampString(normalizedDueAt, 40),
    type: params.type,
    priority: resolvedPriority,
    note: clampString(params.note, 500),
    status: 'pending' as FollowUpStatus,
    dedupeKey: clampString(params.dedupeKey || '', 160),
    autoGenerated: Boolean(params.autoGenerated),
    isCustomerAgreed: Boolean(params.isCustomerAgreed),
    leadTemperature: resolvedTemp,
    completedAt: '',
    cancelledReason: '',
    createdByUid: user.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'companies', params.companyId, 'followups', id), newDocPayload);

    // Sync lead.nextFollowUpAt to earliest open follow-up (never silently overwrite an earlier agreed date)
    const allPending = [...pending, newDocPayload as unknown as FollowUp];
    const earliestDueAt =
      getEarliestPendingFollowUpDueAt(params.leadId, allPending, timezone) || normalizedDueAt;

    const leadSyncPatch: Record<string, unknown> = {
      nextFollowUpAt: clampString(earliestDueAt, 40),
      updatedAt: serverTimestamp(),
    };
    if (params.isCustomerAgreed) {
      leadSyncPatch.followUpDateAgreed = true;
    }

    await updateDoc(doc(db, 'companies', params.companyId, 'leads', params.leadId), leadSyncPatch);

    await appendLeadActivity({
      companyId: params.companyId,
      leadId: params.leadId,
      leadAssigneeUid: params.assignedToUid,
      summary: `${params.autoGenerated ? 'Auto-scheduled' : 'Scheduled'} ${getFollowUpTypeLabel(params.type)} (${resolvedPriority} priority)${params.isCustomerAgreed ? ' [Customer-agreed date]' : ''}${params.note ? ` — ${params.note}` : ''}.`,
      outcome: 'Follow-up Scheduled',
      authorName: user.displayName || 'Team Member',
    });
    invalidateDashboardCache(params.companyId);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateFollowUpFields(
  companyId: string,
  followupId: string,
  updates: Partial<{
    status: FollowUpStatus;
    dueAt: string;
    type: FollowUpType;
    priority: FollowUpPriority;
    note: string;
    assignedToUid: string;
    assignedToName: string;
    isCustomerAgreed: boolean;
    leadTemperature: LeadTemperature;
    completedAt: string;
    cancelledReason: string;
  }>,
  context?: {
    followUp?: FollowUp;
    timezone?: string;
    role?: TenantRole;
    existingFollowUps?: FollowUp[];
    actorName?: string;
  }
): Promise<void> {
  const path = `companies/${companyId}/followups/${followupId}`;
  const timezone = context?.timezone || DEFAULT_CRM_TIMEZONE;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };

  if (updates.status !== undefined) {
    payload.status = updates.status;
    if (updates.status === 'completed' && updates.completedAt === undefined) {
      payload.completedAt = new Date().toISOString();
    }
  }
  if (updates.dueAt !== undefined) {
    const normalized = normalizeDueAtToIsoUtc(updates.dueAt, timezone);
    if (!normalized) throw new Error('Invalid follow-up date and time.');
    payload.dueAt = clampString(normalized, 40);
  }
  if (updates.type !== undefined) payload.type = updates.type;
  if (updates.priority !== undefined) payload.priority = updates.priority;
  if (updates.note !== undefined) payload.note = clampString(updates.note, 500);
  if (updates.assignedToUid !== undefined) {
    payload.assignedToUid = sanitizeUid(updates.assignedToUid, 128);
  }
  if (updates.assignedToName !== undefined) {
    payload.assignedToName = clampString(updates.assignedToName, 100);
  }
  if (updates.isCustomerAgreed !== undefined) {
    payload.isCustomerAgreed = Boolean(updates.isCustomerAgreed);
  }
  if (updates.leadTemperature !== undefined) {
    payload.leadTemperature = updates.leadTemperature;
  }
  if (updates.completedAt !== undefined) {
    payload.completedAt = clampString(updates.completedAt, 40);
  }
  if (updates.cancelledReason !== undefined) {
    payload.cancelledReason = clampString(updates.cancelledReason, 200);
  }

  try {
    await updateDoc(doc(db, 'companies', companyId, 'followups', followupId), payload);
    invalidateDashboardCache(companyId);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  // Sync lead nextFollowUpAt and activity timeline when status or dueAt changed
  const prev = context?.followUp;
  if (prev && (updates.status !== undefined || updates.dueAt !== undefined)) {
    const remainingPending = (
      await fetchPendingFollowUpsForLeadSafe(
        companyId,
        prev.leadId,
        context.role,
        context.existingFollowUps
      )
    )
      .map((item) => {
        if (item.id !== followupId) return item;
        return {
          ...item,
          status: updates.status ?? item.status,
          dueAt: (payload.dueAt as string | undefined) ?? item.dueAt,
        };
      })
      .filter((item) => item.status === 'pending');

    const nextDueAt = getEarliestPendingFollowUpDueAt(prev.leadId, remainingPending, timezone);
    const leadPatch: Record<string, unknown> = {
      nextFollowUpAt: clampString(nextDueAt, 40),
      updatedAt: serverTimestamp(),
    };
    if (updates.status === 'completed') {
      leadPatch.lastContactedAt = new Date().toISOString().slice(0, 16);
    }
    if (updates.isCustomerAgreed !== undefined) {
      leadPatch.followUpDateAgreed = Boolean(updates.isCustomerAgreed);
    }

    try {
      await updateDoc(doc(db, 'companies', companyId, 'leads', prev.leadId), leadPatch);
    } catch {
      // Non-blocking lead sync
    }

    if (updates.status === 'completed') {
      await appendLeadActivity({
        companyId,
        leadId: prev.leadId,
        leadAssigneeUid: prev.assignedToUid,
        summary: `Completed ${getFollowUpTypeLabel(prev.type)} follow-up${prev.note ? ` — ${prev.note}` : ''}.`,
        outcome: 'Follow-up Completed',
        authorName: context.actorName,
      });
    } else if (updates.status === 'cancelled') {
      await appendLeadActivity({
        companyId,
        leadId: prev.leadId,
        leadAssigneeUid: prev.assignedToUid,
        summary: `Cancelled ${getFollowUpTypeLabel(prev.type)} follow-up${updates.cancelledReason ? ` (${updates.cancelledReason})` : ''}.`,
        outcome: 'Follow-up Cancelled',
        authorName: context.actorName,
      });
    } else if (updates.dueAt) {
      await appendLeadActivity({
        companyId,
        leadId: prev.leadId,
        leadAssigneeUid: prev.assignedToUid,
        summary: `Rescheduled ${getFollowUpTypeLabel(updates.type || prev.type)} follow-up${updates.isCustomerAgreed ? ' (customer-agreed date)' : ''}.`,
        outcome: 'Follow-up Rescheduled',
        authorName: context.actorName,
      });
    }
  }
}

export async function updateTeamMember(
  companyId: string,
  member: CompanyMember,
  updates: {
    role?: TenantRole;
    status?: 'active' | 'inactive';
    designation?: string;
    phone?: string;
    joiningDate?: string;
    employeeWorkType?: EmployeeWorkType;
    employeeCode?: string;
    reportingManagerUid?: string;
    reportingManagerName?: string;
    teamId?: string;
    teamName?: string;
    branchName?: string;
  },
  activeCountDelta = 0,
  currentActiveCount = 0
): Promise<void> {
  const memberPath = `companies/${companyId}/members/${member.id}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.role) payload.role = updates.role;
  if (updates.status) payload.status = updates.status;
  if (updates.designation !== undefined) {
    payload.designation = clampString(updates.designation, 80);
  }
  if (updates.phone !== undefined) {
    payload.phone = clampString(updates.phone, 32);
  }
  if (updates.joiningDate !== undefined) {
    payload.joiningDate = clampString(updates.joiningDate, 32);
  }
  if (updates.employeeWorkType !== undefined) {
    payload.employeeWorkType = updates.employeeWorkType;
  }
  if (updates.employeeCode !== undefined) {
    payload.employeeCode = clampString(updates.employeeCode, 40);
  }
  if (updates.reportingManagerUid !== undefined) {
    payload.reportingManagerUid = clampString(updates.reportingManagerUid, 128);
  }
  if (updates.reportingManagerName !== undefined) {
    payload.reportingManagerName = clampString(updates.reportingManagerName, 100);
  }
  if (updates.teamId !== undefined) {
    payload.teamId = clampString(updates.teamId, 128);
  }
  if (updates.teamName !== undefined) {
    payload.teamName = clampString(updates.teamName, 80);
  }
  if (updates.branchName !== undefined) {
    payload.branchName = clampString(updates.branchName, 80);
  }

  try {
    await updateDoc(doc(db, 'companies', companyId, 'members', member.id), payload);

    if (member.uid && member.uid === member.id) {
      const memRef = doc(db, 'userMemberships', member.uid);
      const memSnap = await getDoc(memRef);
      if (memSnap.exists()) {
        const memUpdates: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if (updates.role) memUpdates.role = updates.role;
        if (updates.status) memUpdates.status = updates.status;
        await updateDoc(memRef, memUpdates);
      }
    }

    if (activeCountDelta !== 0) {
      const safeActive = Number.isFinite(Number(currentActiveCount))
        ? Math.max(0, Math.round(Number(currentActiveCount)))
        : 0;
      await updateDoc(doc(db, 'companies', companyId), {
        activeUserCount: Math.max(0, Math.min(500, safeActive + Math.round(activeCountDelta))),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, memberPath);
  }

  const auditAction = updates.status
    ? updates.status === 'active'
      ? 'EMPLOYEE_ACTIVATED'
      : 'EMPLOYEE_DEACTIVATED'
    : updates.role
      ? 'EMPLOYEE_ROLE_CHANGED'
      : 'EMPLOYEE_UPDATED';

  await logCompanyAudit({
    companyId,
    action: auditAction,
    targetType: 'member',
    targetId: member.id,
    summary: `Updated ${member.displayName} (${member.email}): ${Object.entries(updates)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ')}.`,
  });
}

export async function updateCompanySettings(
  companyId: string,
  updates: {
    name: string;
    industry: string;
    city: string;
    companyEmail: string;
    companyPhone: string;
    timezone: string;
    currency: CurrencyCode;
    logoUrl: string;
    faviconUrl: string;
    brandPrimaryColor: string;
    brandAccentColor: string;
    pipelineStages: string[];
    hotFollowUpHours?: number;
    warmFollowUpDays?: number;
    coldFollowUpDays?: number;
  },
  clearFallbackAssets?: { clearLogo?: boolean; clearFavicon?: boolean }
): Promise<void> {
  const path = `companies/${companyId}`;
  const name = clampString(updates.name, 120);
  const industry = clampString(updates.industry, 80);
  const city = clampString(updates.city, 80);
  const companyEmail = clampString(updates.companyEmail, 160);
  const companyPhone = clampString(updates.companyPhone, 32);
  const timezone = clampString(updates.timezone || DEFAULT_TIMEZONE, 64);
  const logoUrl = updates.logoUrl.trim();
  const faviconUrl = updates.faviconUrl.trim();

  const brandPrimaryColor = updates.brandPrimaryColor.trim();
  const brandAccentColor = updates.brandAccentColor.trim();

  if (name.length < 2) throw new Error('Company display name must be at least 2 characters.');
  if (industry.length < 2) throw new Error('Industry must be at least 2 characters.');
  if (city.length < 2) throw new Error('City / region must be at least 2 characters.');
  if (timezone.length < 2) throw new Error('Select a valid company timezone.');
  if (companyEmail && !isValidEmail(companyEmail)) {
    throw new Error('Company contact email must be a valid email address.');
  }
  if (!isSafeLogoUrl(logoUrl)) {
    throw new Error('Logo URL must be empty, an HTTPS URL, or a verified application asset path.');
  }
  if (!isSafeLogoUrl(faviconUrl)) {
    throw new Error(
      'Favicon URL must be empty, an HTTPS URL, or a verified application asset path.'
    );
  }
  if (!isValidHexColor(brandPrimaryColor) || !isValidHexColor(brandAccentColor)) {
    throw new Error('Brand colors must be valid 6-digit hex values (e.g. #142A48).');
  }

  const cleanedStages = updates.pipelineStages
    .map((s) => clampString(s, 60))
    .filter((s) => s.length >= 1)
    .slice(0, 12);

  if (cleanedStages.length < 2) {
    throw new Error('Configure at least 2 sales pipeline stages.');
  }

  const intervals = getCompanyAutomationIntervals({
    hotFollowUpHours: updates.hotFollowUpHours,
    warmFollowUpDays: updates.warmFollowUpDays,
    coldFollowUpDays: updates.coldFollowUpDays,
  });

  try {
    await updateDoc(doc(db, 'companies', companyId), {
      name,
      industry,
      city,
      companyEmail,
      companyPhone,
      timezone,
      currency: updates.currency,
      logoUrl,
      faviconUrl,
      brandPrimaryColor,
      brandAccentColor,
      pipelineStages: cleanedStages,
      hotFollowUpHours: intervals.hotFollowUpHours,
      warmFollowUpDays: intervals.warmFollowUpDays,
      coldFollowUpDays: intervals.coldFollowUpDays,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  // Optionally clear fallback base64 if admin replaced with a direct URL
  const user = auth.currentUser;
  let fallbackLogoBase64: string | undefined;
  let fallbackLogoMime: AllowedImageMime | undefined;
  let fallbackFaviconBase64: string | undefined;
  let fallbackFaviconMime: AllowedImageMime | undefined;

  if ((clearFallbackAssets?.clearLogo || clearFallbackAssets?.clearFavicon) && user) {
    const assetRef = doc(db, 'companies', companyId, 'brandingAssets', 'default');
    const snap = await getDoc(assetRef);
    if (snap.exists()) {
      const prev = snap.data() as BrandingAssets;
      fallbackLogoBase64 = clearFallbackAssets.clearLogo ? '' : prev.logoBase64;
      fallbackLogoMime = clearFallbackAssets.clearLogo ? '' : prev.logoMime;
      fallbackFaviconBase64 = clearFallbackAssets.clearFavicon ? '' : prev.faviconBase64;
      fallbackFaviconMime = clearFallbackAssets.clearFavicon ? '' : prev.faviconMime;
      await setDoc(assetRef, {
        companyId,
        logoBase64: fallbackLogoBase64,
        logoMime: fallbackLogoMime,
        faviconBase64: fallbackFaviconBase64,
        faviconMime: fallbackFaviconMime,
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      });
    }
  }

  // Keep company-specific login screen branding synced
  await syncPublicBranding({
    companyId,
    name,
    logoUrl,
    faviconUrl,
    brandPrimaryColor,
    brandAccentColor,
    ...(fallbackLogoBase64 !== undefined ? { logoBase64: fallbackLogoBase64 } : {}),
    ...(fallbackLogoMime !== undefined ? { logoMime: fallbackLogoMime } : {}),
    ...(fallbackFaviconBase64 !== undefined ? { faviconBase64: fallbackFaviconBase64 } : {}),
    ...(fallbackFaviconMime !== undefined ? { faviconMime: fallbackFaviconMime } : {}),
  });

  await logCompanyAudit({
    companyId,
    action: 'BRANDING_AND_SETTINGS_UPDATED',
    targetType: 'branding',
    targetId: companyId,
    summary: `Updated white-label settings for ${name} (primary=${brandPrimaryColor}, currency=${updates.currency}, timezone=${timezone}, stages=${cleanedStages.length}).`,
  });
}

export async function seedSampleLeadsForCompany(
  company: Company,
  members: CompanyMember[]
): Promise<number> {
  if (!isSandboxToolsEnabled()) {
    throw new Error(
      'Sample lead seeding is disabled in production to prevent mixing synthetic test records with live customer leads.'
    );
  }
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const activeMembers = members.filter((m) => m.status === 'active');
  const pickAssignee = (idx: number) => {
    if (activeMembers.length === 0) {
      return { uid: user.uid, name: user.displayName || 'Client Admin' };
    }
    const chosen = activeMembers[idx % activeMembers.length];
    return { uid: chosen.uid || chosen.id, name: chosen.displayName };
  };

  const stages = company.pipelineStages.length >= 4 ? company.pipelineStages : DEFAULT_PIPELINE_STAGES;
  const isHealthcare =
    company.id.includes('verdant') || company.industry.toLowerCase().includes('clinic');

  const today = new Date();
  const addDaysIso = (days: number) => {
    const d = new Date(today.getTime() + days * 86400000);
    return d.toISOString().slice(0, 16);
  };

  const sampleSet = isHealthcare
    ? [
        {
          fullName: 'Meenakshi Sundaram',
          companyOrOrg: 'Indiranagar Family Care',
          email: 'meenakshi.s@example.in',
          phone: '+91 98451 22014',
          alternatePhone: '+91 98451 22099',
          city: 'Bengaluru',
          productInterest: 'Orthopedic Rehabilitation (12 Sessions)',
          source: 'Referral' as LeadSource,
          campaignName: 'Doctor Referral Q2',
          stage: stages[Math.min(3, stages.length - 1)],
          temperature: 'hot' as LeadTemperature,
          dealValueInr: 145000,
          notesSummary: 'Requested comprehensive orthopedic rehabilitation package for 12 sessions.',
          dueOffset: 1,
          followUpType: 'meeting' as FollowUpType,
        },
        {
          fullName: 'Arjun Rajagopal',
          companyOrOrg: 'Koramangala Tech Park Wellness',
          email: 'arjun.r@example.in',
          phone: '+91 98451 33190',
          alternatePhone: '',
          city: 'Bengaluru',
          productInterest: 'Corporate Annual Preventive Screening (60 Staff)',
          source: 'Website' as LeadSource,
          campaignName: 'Corporate Wellness Search',
          stage: stages[Math.min(4, stages.length - 1)],
          temperature: 'hot' as LeadTemperature,
          dealValueInr: 420000,
          notesSummary: 'Corporate annual preventive screening contract for 60 employees.',
          dueOffset: 0,
          followUpType: 'proposal' as FollowUpType,
        },
        {
          fullName: 'Shruti Hegde',
          companyOrOrg: 'Private Patient',
          email: 'shruti.hegde@example.in',
          phone: '+91 98802 44812',
          alternatePhone: '',
          city: 'Mysuru',
          productInterest: 'Clear Dental Aligners',
          source: 'Phone Inquiry' as LeadSource,
          campaignName: 'Smile Care Helpline',
          stage: stages[Math.min(2, stages.length - 1)],
          temperature: 'warm' as LeadTemperature,
          dealValueInr: 68000,
          notesSummary: 'Dental aligner consultation booked with Dr. Nair next Tuesday.',
          dueOffset: 2,
          followUpType: 'call' as FollowUpType,
        },
        {
          fullName: 'Prashanth Gowda',
          companyOrOrg: 'Whitefield Logistics Pvt. Ltd.',
          email: 'prashanth.g@example.in',
          phone: '+91 99001 55210',
          alternatePhone: '+91 80 4120 9910',
          city: 'Bengaluru',
          productInterest: 'Quarterly Occupational Health Checkup',
          source: 'Partner' as LeadSource,
          campaignName: 'Industrial Park Outreach',
          stage: stages[0],
          temperature: 'unclassified' as LeadTemperature,
          dealValueInr: 210000,
          notesSummary: 'Initial inquiry for quarterly occupational health checkups.',
          dueOffset: 4,
          followUpType: 'check_in' as FollowUpType,
        },
      ]
    : [
        {
          fullName: 'Rajeshwar Chitale',
          companyOrOrg: 'Chitale Precision Auto Components',
          email: 'rajeshwar@chitaleprecision.in',
          phone: '+91 98220 61409',
          alternatePhone: '+91 98220 61410',
          city: 'Pune',
          productInterest: 'Flagship Hybrid SUV Top Trim',
          source: 'Walk-in' as LeadSource,
          campaignName: 'Baner Showroom Walk-in',
          stage: stages[Math.min(3, stages.length - 1)],
          temperature: 'hot' as LeadTemperature,
          dealValueInr: 2450000,
          notesSummary: 'Interested in Flagship Hybrid SUV top trim; trade-in valuation requested.',
          dueOffset: 0,
          followUpType: 'demo' as FollowUpType,
        },
        {
          fullName: 'Neha Gokhale',
          companyOrOrg: 'Sahyadri Hospitality Group',
          email: 'neha.gokhale@sahyadrihotels.in',
          phone: '+91 98220 77832',
          alternatePhone: '+91 20 6712 4401',
          city: 'Pune',
          productInterest: '4x Executive Sedans (Airport Fleet)',
          source: 'Referral' as LeadSource,
          campaignName: 'Corporate Fleet Program',
          stage: stages[Math.min(4, stages.length - 1)],
          temperature: 'hot' as LeadTemperature,
          dealValueInr: 6800000,
          notesSummary: 'Fleet purchase of 4 executive sedans for airport transfer operations.',
          dueOffset: 1,
          followUpType: 'proposal' as FollowUpType,
        },
        {
          fullName: 'Sandeep Bhosale',
          companyOrOrg: 'Individual Buyer',
          email: 'sandeep.bhosale@example.in',
          phone: '+91 97650 31884',
          alternatePhone: '',
          city: 'Pimpri-Chinchwad',
          productInterest: 'Compact EV Long-Range',
          source: 'Website' as LeadSource,
          campaignName: 'EV Festive Test Drive',
          stage: stages[Math.min(2, stages.length - 1)],
          temperature: 'warm' as LeadTemperature,
          dealValueInr: 1620000,
          notesSummary: 'Booked weekend EV test drive at Baner showroom.',
          dueOffset: 2,
          followUpType: 'call' as FollowUpType,
        },
        {
          fullName: 'Pallavi Kulkarni',
          companyOrOrg: 'Deccan Infrastructure Consultants',
          email: 'pallavi.k@deccaninfra.in',
          phone: '+91 98500 90412',
          alternatePhone: '',
          city: 'Nashik',
          productInterest: 'Corporate Lease SUV Fleet',
          source: 'Campaign' as LeadSource,
          campaignName: 'LinkedIn Corporate Lease',
          stage: stages[0],
          temperature: 'unclassified' as LeadTemperature,
          dealValueInr: 1890000,
          notesSummary: 'Requested corporate lease brochure and GST input credit breakdown.',
          dueOffset: 3,
          followUpType: 'check_in' as FollowUpType,
        },
      ];

  let count = company.leadCount;
  for (let i = 0; i < sampleSet.length; i++) {
    const item = sampleSet[i];
    const assignee = pickAssignee(i);
    const dueAt = addDaysIso(item.dueOffset);

    const leadId = await createLead(company.id, count, {
      fullName: item.fullName,
      companyOrOrg: item.companyOrOrg,
      email: item.email,
      phone: item.phone,
      alternatePhone: item.alternatePhone,
      city: item.city,
      productInterest: item.productInterest,
      source: item.source,
      campaignName: item.campaignName,
      stage: item.stage,
      lead_temperature: item.temperature,
      temperature: item.temperature,
      expectedDealValue: item.dealValueInr,
      dealValueInr: item.dealValueInr,
      convertedDealValue: 0,
      assignedToUid: assignee.uid,
      assignedToName: assignee.name,
      nextFollowUpAt: dueAt,
      lastContactedAt: new Date().toISOString().slice(0, 16),
      notesSummary: item.notesSummary,
      lostReason: '',
      company,
      skipAutoFollowUp: true,
    });
    count += 1;

    await createFollowUp({
      companyId: company.id,
      leadId,
      leadName: item.fullName,
      assignedToUid: assignee.uid,
      assignedToName: assignee.name,
      dueAt,
      type: item.followUpType,
      priority: item.temperature === 'hot' ? 'high' : item.temperature === 'warm' ? 'medium' : 'low',
      note: item.notesSummary,
      leadTemperature: item.temperature,
      timezone: company.timezone || DEFAULT_CRM_TIMEZONE,
      dedupeMode: 'skip',
    });

    await addLeadInteraction({
      companyId: company.id,
      leadId,
      leadAssigneeUid: assignee.uid,
      channel: 'call',
      summary: item.notesSummary,
      outcome: 'Qualified next step',
      authorName: user.displayName || 'Client Administrator',
    });
  }

  return sampleSet.length;
}

// ============================================================================
// Live Client-Side Firestore Cross-Tenant Probe
// ============================================================================
export async function probeCrossTenantFirestoreRead(targetCompanyId: string): Promise<{
  denied: boolean;
  code: string;
  message: string;
}> {
  try {
    const q = query(
      collection(db, 'companies', targetCompanyId, 'leads'),
      where('companyId', '==', targetCompanyId),
      limit(5)
    );
    const snap = await getDocs(q);
    return {
      denied: false,
      code: 'ALLOWED',
      message: `Read returned ${snap.size} document(s).`,
    };
  } catch (error) {
    const err = error as { code?: string; message?: string };
    const code = err.code || 'permission-denied';
    return {
      denied: code.includes('permission-denied') || (err.message || '').includes('permissions'),
      code,
      message: err.message || 'Missing or insufficient permissions.',
    };
  }
}

export async function getUserMembershipDoc(uid: string): Promise<UserMembership | null> {
  const path = `userMemberships/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'userMemberships', uid));
    return snap.exists() ? (snap.data() as UserMembership) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

// ============================================================================
// Bulk Lead Import (Controlled Batches) & Import History
// ============================================================================
export const IMPORT_BATCH_SIZE = 50;

export function subscribeImportHistory(
  companyId: string,
  onData: (records: ImportHistoryRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `companies/${companyId}/importHistory`;
  const q = query(
    collection(db, 'companies', companyId, 'importHistory'),
    where('companyId', '==', companyId),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as ImportHistoryRecord);
      list.sort((a, b) => {
        const aTime =
          a.createdAt && typeof a.createdAt === 'object' && 'toMillis' in a.createdAt
            ? a.createdAt.toMillis()
            : 0;
        const bTime =
          b.createdAt && typeof b.createdAt === 'object' && 'toMillis' in b.createdAt
            ? b.createdAt.toMillis()
            : 0;
        return bTime - aTime;
      });
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

/**
 * Loads existing company leads (bounded to 2,000) for same-company duplicate detection before import.
 */
export async function fetchCompanyLeadsForImportDedup(companyId: string): Promise<Lead[]> {
  const path = `companies/${companyId}/leads`;
  try {
    const q = query(
      collection(db, 'companies', companyId, 'leads'),
      where('companyId', '==', companyId),
      limit(2000)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Lead);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export interface BulkImportProgress {
  processed: number;
  total: number;
  currentBatch: number;
  totalBatches: number;
}

export interface BulkImportExecutionResult {
  historyId: string;
  importedCount: number;
  updatedCount: number;
  duplicateSkippedCount: number;
  failedCount: number;
  status: 'completed' | 'partial' | 'failed';
  batchErrors?: string[];
}

function sanitizeCasePreservingUid(raw: string, fallback = 'unassigned'): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
  return cleaned || fallback;
}

/**
 * Step 8: Commits confirmed new leads and optional selective duplicate updates in controlled
 * Firestore batches (50 records per batch), updates aggregate leadCount, and saves an append-only
 * ImportHistory record without permanently storing the uploaded spreadsheet file.
 */
export async function executeBulkLeadImport(params: {
  companyId: string;
  role: TenantRole;
  currentLeadCount: number;
  fileName: string;
  fileFormat: ImportFileFormat;
  actorName: string;
  totalRows: number;
  newRows: ParsedLeadImportRow[];
  duplicateRows: DuplicateImportRow[];
  initialFailedCount: number;
  duplicateMode: ImportDuplicateMode;
  selectedUpdateFields: LeadImportField[];
  assignmentMode: ImportAssignmentMode;
  assignedToName: string;
  onProgress?: (progress: BulkImportProgress) => void;
}): Promise<BulkImportExecutionResult> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Authentication required.');
  if (params.role !== 'client_admin' && params.role !== 'sales_manager') {
    throw new Error('Only Client Administrators and Sales Managers can run bulk lead imports.');
  }

  type OpItem =
    | { kind: 'create'; row: ParsedLeadImportRow }
    | { kind: 'update'; lead: Lead; patch: Record<string, unknown> };

  const ops: OpItem[] = [];
  for (const row of params.newRows) {
    ops.push({ kind: 'create', row });
  }

  let duplicateSkippedCount = 0;
  if (params.duplicateMode === 'update_selected' && params.selectedUpdateFields.length > 0) {
    // Deduplicate target lead IDs so the same existing lead isn't updated twice in one batch
    const seenLeadIds = new Set<string>();
    for (const dup of params.duplicateRows) {
      if (!dup.existingLead || seenLeadIds.has(dup.existingLead.id)) {
        duplicateSkippedCount++;
        continue;
      }
      const patch = buildSelectiveDuplicatePatch(
        dup.existingLead,
        dup.parsed,
        params.selectedUpdateFields
      );
      if (patch) {
        seenLeadIds.add(dup.existingLead.id);
        ops.push({ kind: 'update', lead: dup.existingLead, patch });
      } else {
        duplicateSkippedCount++;
      }
    }
  } else {
    duplicateSkippedCount = params.duplicateRows.length;
  }

  const buildCreatePayload = (id: string, r: ParsedLeadImportRow) => {
    const resolvedTemp = normalizeLeadTemperature(r.lead_temperature);
    const resolvedStatus = deriveLeadStatusFromStage(r.stage, 'open');
    const safeDealValue = Number.isFinite(r.expectedDealValue)
      ? Math.min(1000000000, Math.max(0, Math.round(r.expectedDealValue)))
      : 0;
    return {
      id,
      companyId: params.companyId,
      fullName: clampString(r.fullName, 120),
      companyOrOrg: '',
      email: clampString(r.email, 160),
      phone: clampString(r.phone, 32),
      alternatePhone: clampString(r.alternatePhone, 32),
      city: clampString(r.city, 80),
      productInterest: clampString(r.productInterest, 160),
      source: r.source,
      campaignName: clampString(r.campaignName, 120),
      stage: clampString(r.stage, 60) || 'New Enquiry',
      lead_temperature: resolvedTemp,
      temperature: resolvedTemp,
      expectedDealValue: safeDealValue,
      convertedDealValue: resolvedStatus === 'won' ? safeDealValue : 0,
      dealValueInr: safeDealValue,
      assignedToUid: sanitizeCasePreservingUid(r.assignedToUid, 'unassigned'),
      assignedToName: clampString(r.assignedToName, 100) || 'Unassigned',
      nextFollowUpAt: clampString(r.nextFollowUpAt, 40),
      lastContactedAt: '',
      notesSummary: clampString(r.notesSummary, 1000),
      lostReason: '',
      status: resolvedStatus,
      isArchived: false,
      archivedAt: '',
      phoneNormalized: clampString(r.phoneNormalized, 20),
      emailNormalized: clampString(r.emailNormalized, 160),
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
  };

  const totalOps = ops.length;
  const totalBatches = Math.max(1, Math.ceil(totalOps / IMPORT_BATCH_SIZE));
  let importedCount = 0;
  let updatedCount = 0;
  let batchFailedCount = 0;
  const uniqueBatchErrors = new Set<string>();

  for (let b = 0; b < totalOps; b += IMPORT_BATCH_SIZE) {
    const chunk = ops.slice(b, b + IMPORT_BATCH_SIZE);
    const currentBatch = Math.floor(b / IMPORT_BATCH_SIZE) + 1;
    const batch = writeBatch(db);
    let chunkCreates = 0;
    let chunkUpdates = 0;

    const preparedOps = chunk.map((op) => {
      if (op.kind === 'create') {
        const id = generateDocId('lead');
        const leadRef = doc(db, 'companies', params.companyId, 'leads', id);
        const payload = buildCreatePayload(id, op.row);
        batch.set(leadRef, payload);
        chunkCreates++;
        return { kind: 'create' as const, leadRef, payload, rowNumber: op.row.rowNumber };
      }
      const leadRef = doc(db, 'companies', params.companyId, 'leads', op.lead.id);
      const patchPayload = { ...op.patch };
      if (typeof patchPayload.assignedToUid === 'string') {
        patchPayload.assignedToUid = sanitizeCasePreservingUid(
          patchPayload.assignedToUid,
          'unassigned'
        );
      }
      const updatePayload = {
        ...patchPayload,
        updatedAt: serverTimestamp(),
      };
      batch.update(leadRef, updatePayload);
      chunkUpdates++;
      return { kind: 'update' as const, leadRef, payload: updatePayload, rowNumber: 0 };
    });

    try {
      await batch.commit();
      importedCount += chunkCreates;
      updatedCount += chunkUpdates;
    } catch {
      // Fallback to individual writes so one invalid record never drops the rest of the batch
      for (const item of preparedOps) {
        try {
          if (item.kind === 'create') {
            await setDoc(item.leadRef, item.payload);
            importedCount++;
          } else {
            await updateDoc(item.leadRef, item.payload);
            updatedCount++;
          }
        } catch (itemErr) {
          batchFailedCount++;
          if (uniqueBatchErrors.size < 5) {
            const rawMsg = itemErr instanceof Error ? itemErr.message : String(itemErr);
            const prefix = item.rowNumber > 0 ? `Row ${item.rowNumber}: ` : '';
            uniqueBatchErrors.add(`${prefix}${rawMsg}`);
          }
        }
      }
    }

    params.onProgress?.({
      processed: Math.min(totalOps, b + chunk.length),
      total: totalOps,
      currentBatch,
      totalBatches,
    });
  }

  if (importedCount > 0) {
    try {
      const safeLeadCount = Number.isFinite(Number(params.currentLeadCount))
        ? Math.max(0, Math.round(Number(params.currentLeadCount)))
        : 0;
      await updateDoc(doc(db, 'companies', params.companyId), {
        leadCount: Math.min(100000, safeLeadCount + importedCount),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-blocking aggregate count sync
    }
  }

  const totalFailed = params.initialFailedCount + batchFailedCount;
  const status: 'completed' | 'partial' | 'failed' =
    importedCount === 0 && updatedCount === 0 && totalFailed > 0
      ? 'failed'
      : totalFailed > 0
        ? 'partial'
        : 'completed';

  const historyId = generateDocId('imp');
  const historyPath = `companies/${params.companyId}/importHistory/${historyId}`;
  const cleanUpdatedFields =
    params.duplicateMode === 'update_selected'
      ? params.selectedUpdateFields.slice(0, 14).map((f) => String(f).slice(0, 40))
      : [];

  try {
    await setDoc(doc(db, 'companies', params.companyId, 'importHistory', historyId), {
      id: historyId,
      companyId: params.companyId,
      fileName: clampString(params.fileName, 200) || 'import.csv',
      fileFormat: params.fileFormat,
      importedByUid: user.uid,
      importedByName: clampString(params.actorName || user.displayName || 'Team Member', 100),
      importedByEmail: user.email.toLowerCase(),
      totalRows: Math.min(5000, Math.max(0, Math.round(params.totalRows))),
      importedCount: Math.min(5000, Math.max(0, Math.round(importedCount))),
      updatedCount: Math.min(5000, Math.max(0, Math.round(updatedCount))),
      duplicateCount: Math.min(5000, Math.max(0, Math.round(params.duplicateRows.length))),
      failedCount: Math.min(5000, Math.max(0, Math.round(totalFailed))),
      duplicateMode: params.duplicateMode,
      updatedFields: cleanUpdatedFields,
      assignmentMode: params.assignmentMode,
      assignedToName: clampString(params.assignedToName || 'Unassigned', 100),
      status,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, historyPath);
  }

  if (params.role === 'client_admin') {
    await logCompanyAudit({
      companyId: params.companyId,
      action: 'BULK_LEAD_IMPORT',
      targetType: 'import',
      targetId: historyId,
      summary: `Imported ${importedCount} new leads and updated ${updatedCount} duplicates from ${clampString(
        params.fileName,
        80
      )} (${params.duplicateRows.length} duplicates, ${totalFailed} failed).`,
    });
  }

  invalidateDashboardCache(params.companyId);

  return {
    historyId,
    importedCount,
    updatedCount,
    duplicateSkippedCount,
    failedCount: totalFailed,
    status,
    batchErrors: uniqueBatchErrors.size > 0 ? Array.from(uniqueBatchErrors) : undefined,
  };
}

// ============================================================================
// Stage 7: Official Meta Lead Ads Persistence & 12-Step Firestore Ingestion Sync
// ============================================================================

export const DEFAULT_META_FIELD_MAPPING: MetaFieldMapping = {
  fullName: 'full_name',
  phone: 'phone_number',
  alternatePhone: 'alternative_phone',
  email: 'email',
  city: 'city',
  productInterest: 'product_interest',
  notesSummary: 'comments',
};

function sanitizeMetaFieldMapping(input?: Partial<MetaFieldMapping>): MetaFieldMapping {
  return {
    fullName: clampString(input?.fullName ?? DEFAULT_META_FIELD_MAPPING.fullName, 80),
    phone: clampString(input?.phone ?? DEFAULT_META_FIELD_MAPPING.phone, 80),
    alternatePhone: clampString(
      input?.alternatePhone ?? DEFAULT_META_FIELD_MAPPING.alternatePhone,
      80
    ),
    email: clampString(input?.email ?? DEFAULT_META_FIELD_MAPPING.email, 80),
    city: clampString(input?.city ?? DEFAULT_META_FIELD_MAPPING.city, 80),
    productInterest: clampString(
      input?.productInterest ?? DEFAULT_META_FIELD_MAPPING.productInterest,
      80
    ),
    notesSummary: clampString(input?.notesSummary ?? DEFAULT_META_FIELD_MAPPING.notesSummary, 80),
  };
}

export async function fetchMetaIntegrationConfig(
  companyId: string
): Promise<MetaIntegrationConfig | null> {
  try {
    const snap = await getDoc(doc(db, 'companies', companyId, 'integrations', 'meta_ads'));
    return snap.exists() ? (snap.data() as MetaIntegrationConfig) : null;
  } catch {
    return null;
  }
}

export async function saveMetaIntegrationConfig(
  companyId: string,
  patch: Partial<{
    status: MetaConnectionStatus;
    metaUserId: string;
    metaAccountName: string;
    connectedPageId: string;
    connectedPageName: string;
    instagramAccountUsername: string;
    webhookSubscribed: boolean;
    selectedFormId: string;
    selectedFormName: string;
    fieldMapping: Partial<MetaFieldMapping>;
    assignmentMode: MetaAssignmentMode;
    automaticStrategy: MetaAutomaticStrategy;
    defaultAssigneeUid: string;
    defaultAssigneeName: string;
    lastLeadReceivedAt: string;
    lastLeadName: string;
    lastLeadId: string;
    totalLeadsCaptured: number;
    lastRealTestAt: string;
    lastRealTestStatus: string;
    lastSyntheticTestAt: string;
    lastSyntheticTestStatus: string;
  }>,
  audit?: { action: string; summary: string }
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const refDoc = doc(db, 'companies', companyId, 'integrations', 'meta_ads');
  const path = `companies/${companyId}/integrations/meta_ads`;

  let existing: MetaIntegrationConfig | null = null;
  try {
    const snap = await getDoc(refDoc);
    if (snap.exists()) existing = snap.data() as MetaIntegrationConfig;
  } catch {
    existing = null;
  }

  const mergedMapping = sanitizeMetaFieldMapping({
    ...(existing?.fieldMapping || DEFAULT_META_FIELD_MAPPING),
    ...(patch.fieldMapping || {}),
  });

  const sharedFields = {
    status: (patch.status ?? existing?.status ?? 'setup_required') as MetaConnectionStatus,
    metaUserId: clampString(patch.metaUserId ?? existing?.metaUserId ?? '', 64),
    metaAccountName: clampString(patch.metaAccountName ?? existing?.metaAccountName ?? '', 120),
    connectedPageId: clampString(patch.connectedPageId ?? existing?.connectedPageId ?? '', 64),
    connectedPageName: clampString(
      patch.connectedPageName ?? existing?.connectedPageName ?? '',
      160
    ),
    instagramAccountUsername: clampString(
      patch.instagramAccountUsername ?? existing?.instagramAccountUsername ?? '',
      120
    ),
    webhookSubscribed: Boolean(patch.webhookSubscribed ?? existing?.webhookSubscribed ?? false),
    selectedFormId: clampString(patch.selectedFormId ?? existing?.selectedFormId ?? '', 64),
    selectedFormName: clampString(patch.selectedFormName ?? existing?.selectedFormName ?? '', 160),
    fieldMapping: mergedMapping,
    assignmentMode: (patch.assignmentMode ??
      existing?.assignmentMode ??
      'automatic') as MetaAssignmentMode,
    automaticStrategy: (patch.automaticStrategy ??
      existing?.automaticStrategy ??
      'default_executive') as MetaAutomaticStrategy,
    defaultAssigneeUid: clampString(
      patch.defaultAssigneeUid ?? existing?.defaultAssigneeUid ?? UNASSIGNED_UID,
      128
    ),
    defaultAssigneeName: clampString(
      patch.defaultAssigneeName ?? existing?.defaultAssigneeName ?? 'Unassigned',
      100
    ),
    lastLeadReceivedAt: clampString(
      patch.lastLeadReceivedAt ?? existing?.lastLeadReceivedAt ?? '',
      40
    ),
    lastLeadName: clampString(patch.lastLeadName ?? existing?.lastLeadName ?? '', 120),
    lastLeadId: clampString(patch.lastLeadId ?? existing?.lastLeadId ?? '', 128),
    totalLeadsCaptured: Math.min(
      1000000,
      Math.max(0, Math.round(Number(patch.totalLeadsCaptured ?? existing?.totalLeadsCaptured ?? 0)))
    ),
    lastRealTestAt: clampString(patch.lastRealTestAt ?? existing?.lastRealTestAt ?? '', 40),
    lastRealTestStatus: clampString(
      patch.lastRealTestStatus ?? existing?.lastRealTestStatus ?? '',
      160
    ),
    lastSyntheticTestAt: clampString(
      patch.lastSyntheticTestAt ?? existing?.lastSyntheticTestAt ?? '',
      40
    ),
    lastSyntheticTestStatus: clampString(
      patch.lastSyntheticTestStatus ?? existing?.lastSyntheticTestStatus ?? '',
      160
    ),
    updatedByUid: user.uid,
    updatedAt: serverTimestamp(),
  };

  try {
    if (existing) {
      await updateDoc(refDoc, sharedFields);
    } else {
      await setDoc(refDoc, {
        id: 'meta_ads',
        companyId,
        provider: 'meta_ads',
        ...sharedFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }

  if (audit) {
    try {
      await logCompanyAudit({
        companyId,
        action: audit.action,
        targetType: 'integration',
        targetId: 'meta_ads',
        summary: audit.summary,
      });
    } catch {
      // Non-blocking audit write
    }
  }
}

export async function fetchIntegrationEvents(
  companyId: string,
  maxDocs = 50
): Promise<IntegrationEventLog[]> {
  try {
    const q = query(
      collection(db, 'companies', companyId, 'integrationEvents'),
      where('companyId', '==', companyId),
      limit(Math.min(100, Math.max(10, maxDocs)))
    );
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => d.data() as IntegrationEventLog);
    list.sort((a, b) => {
      const aTime =
        a.createdAt && typeof a.createdAt === 'object' && 'toMillis' in a.createdAt
          ? a.createdAt.toMillis()
          : typeof a.createdAt === 'string'
            ? new Date(a.createdAt).getTime()
            : 0;
      const bTime =
        b.createdAt && typeof b.createdAt === 'object' && 'toMillis' in b.createdAt
          ? b.createdAt.toMillis()
          : typeof b.createdAt === 'string'
            ? new Date(b.createdAt).getTime()
            : 0;
      return bTime - aTime;
    });
    return list;
  } catch {
    return [];
  }
}

export async function upsertIntegrationEvent(
  companyId: string,
  event: {
    id: string;
    provider?: IntegrationProvider;
    eventType: IntegrationEventType;
    status: IntegrationEventStatus;
    providerLeadId: string;
    pageId: string;
    formId: string;
    errorCode: string;
    errorMessage: string;
    retryCount: number;
    isSynthetic: boolean;
  }
): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const safeId = sanitizeId(event.id, 128);
  if (!safeId) return;

  const safeProvider: IntegrationProvider = event.provider || 'meta_ads';
  const sanitizedMessage = sanitizeIntegrationLogMessage(event.errorMessage || '', 500);
  const refDoc = doc(db, 'companies', companyId, 'integrationEvents', safeId);
  try {
    const existingSnap = await getDoc(refDoc);
    if (existingSnap.exists()) {
      await updateDoc(refDoc, {
        status: event.status,
        errorCode: clampString(event.errorCode || '', 80),
        errorMessage: sanitizedMessage,
        retryCount: Math.min(20, Math.max(0, Math.round(Number(event.retryCount) || 0))),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(refDoc, {
        id: safeId,
        companyId,
        provider: safeProvider,
        eventType: event.eventType,
        status: event.status,
        providerLeadId: clampString(event.providerLeadId || '', 128),
        pageId: clampString(event.pageId || '', 64),
        formId: clampString(event.formId || '', 64),
        errorCode: clampString(event.errorCode || '', 80),
        errorMessage: sanitizedMessage,
        retryCount: Math.min(20, Math.max(0, Math.round(Number(event.retryCount) || 0))),
        isSynthetic: Boolean(event.isSynthetic),
        createdByUid: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-blocking audit log sync
  }
}

export interface SyncMetaLeadsResult {
  createdIds: string[];
  updatedIds: string[];
  skippedDuplicateIds: string[];
  syncedCaptureIds: string[];
  lastCapturedLead?: {
    id: string;
    providerLeadId: string;
    fullName: string;
    capturedAt: string;
  };
}

/**
 * Completes Steps 6–12 of Meta Lead Ads ingestion inside the authorized tenant's Firestore workspace:
 * - Idempotency check on metaLeadId (never creates duplicate leads)
 * - Safe enrichment on existing normalized phone/email match (never overwrites manual qualification)
 * - Creates new Lead with source='Meta Ads', lead_temperature='unclassified', full attribution IDs,
 *   assigned salesperson, and automatic initial follow-up task when assigned.
 */
export async function syncCapturedMetaLeadsToFirestore(params: {
  company: Company;
  role: TenantRole;
  capturedLeads: CapturedMetaLeadPayload[];
  existingLeads: Lead[];
  existingFollowUps: FollowUp[];
  members: CompanyMember[];
  actorName: string;
}): Promise<SyncMetaLeadsResult> {
  const { company, role, capturedLeads, existingLeads, existingFollowUps, members, actorName } =
    params;
  const result: SyncMetaLeadsResult = {
    createdIds: [],
    updatedIds: [],
    skippedDuplicateIds: [],
    syncedCaptureIds: [],
  };
  if (capturedLeads.length === 0) return result;
  if (role !== 'client_admin' && role !== 'sales_manager') return result;

  // Build mutable local lookup indexes so multiple leads in one sync batch stay idempotent
  const knownMetaLeadIds = new Set<string>();
  const leadsByPhone = new Map<string, Lead>();
  const leadsByEmail = new Map<string, Lead>();

  for (const lead of existingLeads) {
    if (lead.metaLeadId) knownMetaLeadIds.add(lead.metaLeadId);
    const pKey = lead.phoneNormalized || normalizePhoneForDuplicate(lead.phone);
    if (pKey && !leadsByPhone.has(pKey)) leadsByPhone.set(pKey, lead);
    const eKey = (lead.emailNormalized || lead.email || '').trim().toLowerCase();
    if (eKey && !leadsByEmail.has(eKey)) leadsByEmail.set(eKey, lead);
  }

  const activeMemberIds = new Set(
    members.filter((m) => m.status === 'active').map((m) => m.uid || m.id)
  );
  let runningLeadCount = company.leadCount || existingLeads.length;
  const firstStage = company.pipelineStages[0] || DEFAULT_PIPELINE_STAGES[0];

  for (const item of capturedLeads) {
    if (item.companyId !== company.id) continue;

    // Step 6: Provider leadgen_id idempotency check
    if (item.providerLeadId && knownMetaLeadIds.has(item.providerLeadId)) {
      result.skippedDuplicateIds.push(item.providerLeadId);
      result.syncedCaptureIds.push(item.captureId);
      continue;
    }

    const phoneKey = item.phoneNormalized || normalizePhoneForDuplicate(item.phone);
    const emailKey = (item.emailNormalized || item.email || '').trim().toLowerCase();
    const matchedExisting =
      (phoneKey ? leadsByPhone.get(phoneKey) : undefined) ||
      (emailKey ? leadsByEmail.get(emailKey) : undefined);

    // Step 7a: Safe non-destructive update for existing customer match
    if (matchedExisting) {
      const safePatch: UpdateLeadInput = {};
      if (!matchedExisting.email && item.email) safePatch.email = item.email;
      if (!matchedExisting.phone && item.phone) safePatch.phone = item.phone;
      if (!matchedExisting.alternatePhone && item.alternatePhone) {
        safePatch.alternatePhone = item.alternatePhone;
      }
      if (!matchedExisting.city && item.city) safePatch.city = item.city;
      if (!matchedExisting.productInterest && item.productInterest) {
        safePatch.productInterest = item.productInterest;
      }
      if (!matchedExisting.campaignName && item.campaignName) {
        safePatch.campaignName = item.campaignName;
      }
      if (!matchedExisting.metaLeadId && item.providerLeadId) {
        safePatch.metaLeadId = item.providerLeadId;
      }
      if (!matchedExisting.metaPageId && item.pageId) safePatch.metaPageId = item.pageId;
      if (!matchedExisting.metaFormId && item.formId) safePatch.metaFormId = item.formId;
      if (!matchedExisting.metaFormName && item.formName) safePatch.metaFormName = item.formName;
      if (!matchedExisting.metaAdId && item.adId) safePatch.metaAdId = item.adId;
      if (!matchedExisting.metaAdName && item.adName) safePatch.metaAdName = item.adName;
      if (!matchedExisting.metaCampaignId && item.campaignId) {
        safePatch.metaCampaignId = item.campaignId;
      }
      if (!matchedExisting.metaPlatform && item.platform) {
        safePatch.metaPlatform = item.platform;
      }

      if (Object.keys(safePatch).length > 0) {
        await updateLeadFields(company.id, matchedExisting.id, safePatch, {
          previousLead: matchedExisting,
          actorName: item.isSynthetic ? 'Meta Lead Ads (Synthetic Test)' : 'Meta Lead Ads',
          company,
          role,
          existingFollowUps,
          members,
          skipActivityLog: true,
          skipAutomation: true,
        });
      }

      await appendLeadActivity({
        companyId: company.id,
        leadId: matchedExisting.id,
        leadAssigneeUid: matchedExisting.assignedToUid,
        summary: `${item.isSynthetic ? '[SYNTHETIC TEST] ' : ''}Matched existing customer from Meta Lead Ads (${item.platform}, Form: ${item.formName || item.formId}, Leadgen ID: ${item.providerLeadId}). Missing fields enriched without overwriting existing stage or temperature.`,
        outcome: 'Meta Lead Duplicate Matched',
        authorName: actorName || 'Meta Lead Ads',
      });

      if (item.providerLeadId) knownMetaLeadIds.add(item.providerLeadId);
      result.updatedIds.push(matchedExisting.id);
      result.syncedCaptureIds.push(item.captureId);
      result.lastCapturedLead = {
        id: matchedExisting.id,
        providerLeadId: item.providerLeadId,
        fullName: matchedExisting.fullName,
        capturedAt: item.capturedAt,
      };
      continue;
    }

    // Steps 7b–12: Create new Lead with source='Meta Ads', unclassified temp, attribution, assignment & follow-up
    const validAssigneeUid =
      item.assignedToUid &&
      item.assignedToUid !== UNASSIGNED_UID &&
      activeMemberIds.has(item.assignedToUid)
        ? item.assignedToUid
        : UNASSIGNED_UID;
    const validAssigneeName =
      validAssigneeUid === UNASSIGNED_UID
        ? 'Unassigned'
        : members.find((m) => (m.uid || m.id) === validAssigneeUid)?.displayName ||
          item.assignedToName ||
          'Assigned Executive';

    const newLeadId = await createLead(company.id, runningLeadCount, {
      fullName: item.fullName,
      companyOrOrg: '',
      email: item.email,
      phone: item.phone,
      alternatePhone: item.alternatePhone,
      city: item.city,
      productInterest: item.productInterest,
      source: 'Meta Ads',
      campaignName: item.campaignName,
      stage: firstStage,
      lead_temperature: 'unclassified',
      temperature: 'unclassified',
      expectedDealValue: 0,
      assignedToUid: validAssigneeUid,
      assignedToName: validAssigneeName,
      notesSummary: item.notesSummary,
      metaLeadId: item.providerLeadId,
      metaPageId: item.pageId,
      metaFormId: item.formId,
      metaFormName: item.formName,
      metaAdId: item.adId,
      metaAdName: item.adName,
      metaCampaignId: item.campaignId,
      metaPlatform: item.platform,
      actorName: item.isSynthetic ? 'Meta Lead Ads (Synthetic Test)' : 'Meta Lead Ads',
      company,
      // Step 12: Automatically create follow-up task when assigned; skip if manual/unassigned
      skipAutoFollowUp: validAssigneeUid === UNASSIGNED_UID,
    });

    runningLeadCount += 1;
    if (item.providerLeadId) knownMetaLeadIds.add(item.providerLeadId);
    const createdStub = {
      id: newLeadId,
      fullName: item.fullName,
      assignedToUid: validAssigneeUid,
      assignedToName: validAssigneeName,
      phoneNormalized: phoneKey,
      emailNormalized: emailKey,
      metaLeadId: item.providerLeadId,
    } as Lead;
    if (phoneKey) leadsByPhone.set(phoneKey, createdStub);
    if (emailKey) leadsByEmail.set(emailKey, createdStub);

    result.createdIds.push(newLeadId);
    result.syncedCaptureIds.push(item.captureId);
    result.lastCapturedLead = {
      id: newLeadId,
      providerLeadId: item.providerLeadId,
      fullName: item.fullName,
      capturedAt: item.capturedAt,
    };
  }

  return result;
}

// ============================================================================
// Stage 8: Google Ads Lead Forms, Website Lead Capture & Unified Lead Sync
// ============================================================================

export const DEFAULT_GOOGLE_ADS_FIELD_MAPPING: GoogleAdsFieldMapping = {
  fullName: 'FULL_NAME',
  phone: 'PHONE_NUMBER',
  alternatePhone: '',
  email: 'EMAIL',
  city: 'CITY',
  productInterest: 'COMPANY_NAME',
  notesSummary: '',
};

function sanitizeGoogleAdsFieldMapping(raw: Partial<GoogleAdsFieldMapping>): GoogleAdsFieldMapping {
  return {
    fullName: clampString(raw.fullName || 'FULL_NAME', 80),
    phone: clampString(raw.phone || 'PHONE_NUMBER', 80),
    alternatePhone: clampString(raw.alternatePhone || '', 80),
    email: clampString(raw.email || 'EMAIL', 80),
    city: clampString(raw.city || 'CITY', 80),
    productInterest: clampString(raw.productInterest || '', 80),
    notesSummary: clampString(raw.notesSummary || '', 80),
  };
}

export async function fetchGoogleAdsIntegrationConfig(
  companyId: string
): Promise<GoogleAdsIntegrationConfig | null> {
  try {
    const snap = await getDoc(doc(db, 'companies', companyId, 'integrations', 'google_ads'));
    if (!snap.exists()) return null;
    return snap.data() as GoogleAdsIntegrationConfig;
  } catch {
    return null;
  }
}

export async function saveGoogleAdsIntegrationConfig(
  companyId: string,
  patch: Partial<{
    status: GoogleAdsConnectionStatus;
    endpointId: string;
    keyConfigured: boolean;
    keyHint: string;
    fieldMapping: GoogleAdsFieldMapping;
    defaultCampaignName: string;
    assignmentMode: MetaAssignmentMode;
    automaticStrategy: MetaAutomaticStrategy;
    defaultAssigneeUid: string;
    defaultAssigneeName: string;
    lastSubmissionAt: string;
    lastLeadId: string;
    totalLeadsCaptured: number;
    lastTestAt: string;
    lastTestStatus: string;
  }>,
  audit?: { action: string; summary: string }
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const refDoc = doc(db, 'companies', companyId, 'integrations', 'google_ads');
  const path = `companies/${companyId}/integrations/google_ads`;

  let existing: GoogleAdsIntegrationConfig | null = null;
  try {
    const snap = await getDoc(refDoc);
    if (snap.exists()) existing = snap.data() as GoogleAdsIntegrationConfig;
  } catch {
    existing = null;
  }

  const mergedMapping = sanitizeGoogleAdsFieldMapping({
    ...(existing?.fieldMapping || DEFAULT_GOOGLE_ADS_FIELD_MAPPING),
    ...(patch.fieldMapping || {}),
  });

  const sharedFields = {
    status: (patch.status ?? existing?.status ?? 'not_configured') as GoogleAdsConnectionStatus,
    endpointId: clampString(patch.endpointId ?? existing?.endpointId ?? '', 80),
    keyConfigured: Boolean(patch.keyConfigured ?? existing?.keyConfigured ?? false),
    keyHint: clampString(patch.keyHint ?? existing?.keyHint ?? '', 32),
    fieldMapping: mergedMapping,
    defaultCampaignName: clampString(
      patch.defaultCampaignName ?? existing?.defaultCampaignName ?? 'Google Ads Lead Form',
      120
    ),
    assignmentMode: (patch.assignmentMode ??
      existing?.assignmentMode ??
      'automatic') as MetaAssignmentMode,
    automaticStrategy: (patch.automaticStrategy ??
      existing?.automaticStrategy ??
      'default_executive') as MetaAutomaticStrategy,
    defaultAssigneeUid: clampString(
      patch.defaultAssigneeUid ?? existing?.defaultAssigneeUid ?? UNASSIGNED_UID,
      128
    ),
    defaultAssigneeName: clampString(
      patch.defaultAssigneeName ?? existing?.defaultAssigneeName ?? 'Unassigned',
      100
    ),
    lastSubmissionAt: clampString(patch.lastSubmissionAt ?? existing?.lastSubmissionAt ?? '', 40),
    lastLeadId: clampString(patch.lastLeadId ?? existing?.lastLeadId ?? '', 128),
    totalLeadsCaptured: Math.min(
      1000000,
      Math.max(0, Math.round(Number(patch.totalLeadsCaptured ?? existing?.totalLeadsCaptured ?? 0)))
    ),
    lastTestAt: clampString(patch.lastTestAt ?? existing?.lastTestAt ?? '', 40),
    lastTestStatus: clampString(patch.lastTestStatus ?? existing?.lastTestStatus ?? '', 160),
    updatedByUid: user.uid,
    updatedAt: serverTimestamp(),
  };

  try {
    if (existing) {
      await updateDoc(refDoc, sharedFields);
    } else {
      await setDoc(refDoc, {
        id: 'google_ads',
        companyId,
        provider: 'google_ads',
        ...sharedFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }

  if (audit) {
    try {
      await logCompanyAudit({
        companyId,
        action: audit.action,
        targetType: 'integration',
        targetId: 'google_ads',
        summary: audit.summary,
      });
    } catch {
      // Non-blocking audit write
    }
  }
}

export async function fetchWebsiteCaptureConfig(
  companyId: string
): Promise<WebsiteCaptureIntegrationConfig | null> {
  try {
    const snap = await getDoc(doc(db, 'companies', companyId, 'integrations', 'website_capture'));
    if (!snap.exists()) return null;
    return snap.data() as WebsiteCaptureIntegrationConfig;
  } catch {
    return null;
  }
}

export async function saveWebsiteCaptureConfig(
  companyId: string,
  patch: Partial<{
    status: WebsiteCaptureStatus;
    enabled: boolean;
    formToken: string;
    formLabel: string;
    defaultCampaignName: string;
    allowedOrigins: string[];
    requireConsent: boolean;
    honeypotEnabled: boolean;
    assignmentMode: MetaAssignmentMode;
    automaticStrategy: MetaAutomaticStrategy;
    defaultAssigneeUid: string;
    defaultAssigneeName: string;
    lastSubmissionAt: string;
    lastLeadId: string;
    totalLeadsCaptured: number;
    spamBlockedCount: number;
    rateLimitedCount: number;
  }>,
  audit?: { action: string; summary: string }
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const refDoc = doc(db, 'companies', companyId, 'integrations', 'website_capture');
  const path = `companies/${companyId}/integrations/website_capture`;

  let existing: WebsiteCaptureIntegrationConfig | null = null;
  try {
    const snap = await getDoc(refDoc);
    if (snap.exists()) existing = snap.data() as WebsiteCaptureIntegrationConfig;
  } catch {
    existing = null;
  }

  const rawOrigins = patch.allowedOrigins ?? existing?.allowedOrigins ?? [];
  const cleanedOrigins = Array.from(
    new Set(
      rawOrigins
        .map((o) => clampString(o.trim().replace(/\/+$/, ''), 200))
        .filter((o) => /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(o))
    )
  ).slice(0, 10);

  const sharedFields = {
    status: (patch.status ?? existing?.status ?? 'not_configured') as WebsiteCaptureStatus,
    enabled: Boolean(patch.enabled ?? existing?.enabled ?? false),
    formToken: clampString(patch.formToken ?? existing?.formToken ?? '', 80),
    formLabel: clampString(patch.formLabel ?? existing?.formLabel ?? 'Website Enquiry Form', 120),
    defaultCampaignName: clampString(
      patch.defaultCampaignName ?? existing?.defaultCampaignName ?? 'Website Enquiry',
      120
    ),
    allowedOrigins: cleanedOrigins,
    requireConsent: Boolean(patch.requireConsent ?? existing?.requireConsent ?? false),
    honeypotEnabled: Boolean(patch.honeypotEnabled ?? existing?.honeypotEnabled ?? true),
    assignmentMode: (patch.assignmentMode ??
      existing?.assignmentMode ??
      'automatic') as MetaAssignmentMode,
    automaticStrategy: (patch.automaticStrategy ??
      existing?.automaticStrategy ??
      'default_executive') as MetaAutomaticStrategy,
    defaultAssigneeUid: clampString(
      patch.defaultAssigneeUid ?? existing?.defaultAssigneeUid ?? UNASSIGNED_UID,
      128
    ),
    defaultAssigneeName: clampString(
      patch.defaultAssigneeName ?? existing?.defaultAssigneeName ?? 'Unassigned',
      100
    ),
    lastSubmissionAt: clampString(patch.lastSubmissionAt ?? existing?.lastSubmissionAt ?? '', 40),
    lastLeadId: clampString(patch.lastLeadId ?? existing?.lastLeadId ?? '', 128),
    totalLeadsCaptured: Math.min(
      1000000,
      Math.max(0, Math.round(Number(patch.totalLeadsCaptured ?? existing?.totalLeadsCaptured ?? 0)))
    ),
    spamBlockedCount: Math.min(
      1000000,
      Math.max(0, Math.round(Number(patch.spamBlockedCount ?? existing?.spamBlockedCount ?? 0)))
    ),
    rateLimitedCount: Math.min(
      1000000,
      Math.max(0, Math.round(Number(patch.rateLimitedCount ?? existing?.rateLimitedCount ?? 0)))
    ),
    updatedByUid: user.uid,
    updatedAt: serverTimestamp(),
  };

  try {
    if (existing) {
      await updateDoc(refDoc, sharedFields);
    } else {
      await setDoc(refDoc, {
        id: 'website_capture',
        companyId,
        provider: 'website_capture',
        ...sharedFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }

  if (audit) {
    try {
      await logCompanyAudit({
        companyId,
        action: audit.action,
        targetType: 'integration',
        targetId: 'website_capture',
        summary: audit.summary,
      });
    } catch {
      // Non-blocking audit write
    }
  }
}

/**
 * Unified ingestion pipeline for Google Ads Lead Forms, Website Lead Capture, and Meta Ads:
 * - Strict tenant guard (`item.companyId === company.id`)
 * - Provider lead ID deduplication (`googleLeadId` / `metaLeadId`)
 * - Non-destructive enrichment on normalized phone/email match (never overwrites manual stage/temp)
 * - Creates new leads with exact source (`Google Ads` / `Website` / `Meta Ads`), `unclassified` temp,
 *   UTM/GCLID/consent attribution, verified executive assignment, and automatic follow-up task.
 */
export async function syncCapturedExternalLeadsToFirestore(params: {
  company: Company;
  role: TenantRole;
  capturedLeads: CapturedExternalLeadPayload[];
  existingLeads: Lead[];
  existingFollowUps: FollowUp[];
  members: CompanyMember[];
  actorName: string;
}): Promise<SyncMetaLeadsResult> {
  const { company, role, capturedLeads, existingLeads, existingFollowUps, members, actorName } =
    params;
  const result: SyncMetaLeadsResult = {
    createdIds: [],
    updatedIds: [],
    skippedDuplicateIds: [],
    syncedCaptureIds: [],
  };
  if (capturedLeads.length === 0) return result;
  if (role !== 'client_admin' && role !== 'sales_manager') return result;

  const knownGoogleLeadIds = new Set<string>();
  const knownMetaLeadIds = new Set<string>();
  const leadsByPhone = new Map<string, Lead>();
  const leadsByEmail = new Map<string, Lead>();

  for (const lead of existingLeads) {
    if (lead.googleLeadId) knownGoogleLeadIds.add(lead.googleLeadId);
    if (lead.metaLeadId) knownMetaLeadIds.add(lead.metaLeadId);
    const pKey = lead.phoneNormalized || normalizePhoneForDuplicate(lead.phone);
    if (pKey && !leadsByPhone.has(pKey)) leadsByPhone.set(pKey, lead);
    const eKey = (lead.emailNormalized || lead.email || '').trim().toLowerCase();
    if (eKey && !leadsByEmail.has(eKey)) leadsByEmail.set(eKey, lead);
  }

  const activeMemberIds = new Set(
    members.filter((m) => m.status === 'active').map((m) => m.uid || m.id)
  );
  let runningLeadCount = company.leadCount || existingLeads.length;
  const firstStage = company.pipelineStages[0] || DEFAULT_PIPELINE_STAGES[0];

  for (const item of capturedLeads) {
    if (item.companyId !== company.id) continue;

    const providerLabel =
      item.provider === 'google_ads'
        ? 'Google Ads Lead Form'
        : item.provider === 'website_capture'
          ? 'Website Lead Capture'
          : 'Meta Lead Ads';

    const gLeadId = item.provider === 'google_ads' ? item.providerLeadId : '';
    const gFormId = item.provider === 'google_ads' ? item.formId : '';
    const gCampaignId = item.provider === 'google_ads' ? item.campaignId : '';
    const gAdGroupId = item.provider === 'google_ads' ? item.adGroupId || '' : '';
    const gCreativeId = item.provider === 'google_ads' ? item.creativeId || '' : '';

    // Idempotency on provider lead ID
    if (gLeadId && knownGoogleLeadIds.has(gLeadId)) {
      result.skippedDuplicateIds.push(gLeadId);
      result.syncedCaptureIds.push(item.captureId);
      continue;
    }
    if (item.provider === 'meta_ads' && item.providerLeadId && knownMetaLeadIds.has(item.providerLeadId)) {
      result.skippedDuplicateIds.push(item.providerLeadId);
      result.syncedCaptureIds.push(item.captureId);
      continue;
    }

    const phoneKey = item.phoneNormalized || normalizePhoneForDuplicate(item.phone);
    const emailKey = (item.emailNormalized || item.email || '').trim().toLowerCase();
    const matchedExisting =
      (phoneKey ? leadsByPhone.get(phoneKey) : undefined) ||
      (emailKey ? leadsByEmail.get(emailKey) : undefined);

    if (matchedExisting) {
      const safePatch: UpdateLeadInput = {};
      if (!matchedExisting.email && item.email) safePatch.email = item.email;
      if (!matchedExisting.phone && item.phone) safePatch.phone = item.phone;
      if (!matchedExisting.alternatePhone && item.alternatePhone) {
        safePatch.alternatePhone = item.alternatePhone;
      }
      if (!matchedExisting.city && item.city) safePatch.city = item.city;
      if (!matchedExisting.productInterest && item.productInterest) {
        safePatch.productInterest = item.productInterest;
      }
      if (!matchedExisting.campaignName && item.campaignName) {
        safePatch.campaignName = item.campaignName;
      }
      if (!matchedExisting.googleLeadId && gLeadId) safePatch.googleLeadId = gLeadId;
      if (!matchedExisting.googleFormId && gFormId) safePatch.googleFormId = gFormId;
      if (!matchedExisting.googleCampaignId && gCampaignId) {
        safePatch.googleCampaignId = gCampaignId;
      }
      if (!matchedExisting.googleAdGroupId && gAdGroupId) safePatch.googleAdGroupId = gAdGroupId;
      if (!matchedExisting.googleCreativeId && gCreativeId) {
        safePatch.googleCreativeId = gCreativeId;
      }
      if (!matchedExisting.utmSource && item.utmSource) safePatch.utmSource = item.utmSource;
      if (!matchedExisting.utmMedium && item.utmMedium) safePatch.utmMedium = item.utmMedium;
      if (!matchedExisting.utmCampaign && item.utmCampaign) safePatch.utmCampaign = item.utmCampaign;
      if (!matchedExisting.utmContent && item.utmContent) safePatch.utmContent = item.utmContent;
      if (!matchedExisting.utmTerm && item.utmTerm) safePatch.utmTerm = item.utmTerm;
      if (!matchedExisting.gclid && item.gclid) safePatch.gclid = item.gclid;
      if (matchedExisting.consentGiven === undefined && item.consentGiven !== undefined) {
        safePatch.consentGiven = item.consentGiven;
      }
      if (!matchedExisting.consentText && item.consentText) safePatch.consentText = item.consentText;

      if (Object.keys(safePatch).length > 0) {
        await updateLeadFields(company.id, matchedExisting.id, safePatch, {
          previousLead: matchedExisting,
          actorName: item.isSynthetic ? `${providerLabel} (Test)` : providerLabel,
          company,
          role,
          existingFollowUps,
          members,
          skipActivityLog: true,
          skipAutomation: true,
        });
      }

      await appendLeadActivity({
        companyId: company.id,
        leadId: matchedExisting.id,
        leadAssigneeUid: matchedExisting.assignedToUid,
        summary: `${item.isSynthetic ? '[TEST] ' : ''}Matched existing customer from ${providerLabel} (Ref: ${item.providerLeadId}). Missing details enriched without overwriting existing stage or temperature.`,
        outcome: `${providerLabel} Duplicate Matched`,
        authorName: actorName || providerLabel,
      });

      if (gLeadId) knownGoogleLeadIds.add(gLeadId);
      result.updatedIds.push(matchedExisting.id);
      result.syncedCaptureIds.push(item.captureId);
      result.lastCapturedLead = {
        id: matchedExisting.id,
        providerLeadId: item.providerLeadId,
        fullName: matchedExisting.fullName,
        capturedAt: item.capturedAt,
      };
      continue;
    }

    const validAssigneeUid =
      item.assignedToUid &&
      item.assignedToUid !== UNASSIGNED_UID &&
      activeMemberIds.has(item.assignedToUid)
        ? item.assignedToUid
        : UNASSIGNED_UID;
    const validAssigneeName =
      validAssigneeUid === UNASSIGNED_UID
        ? 'Unassigned'
        : members.find((m) => (m.uid || m.id) === validAssigneeUid)?.displayName ||
          item.assignedToName ||
          'Assigned Executive';

    const resolvedSource: LeadSource =
      item.provider === 'google_ads'
        ? 'Google Ads'
        : item.provider === 'website_capture'
          ? 'Website'
          : 'Meta Ads';

    const newLeadId = await createLead(company.id, runningLeadCount, {
      fullName: item.fullName,
      companyOrOrg: '',
      email: item.email,
      phone: item.phone,
      alternatePhone: item.alternatePhone,
      city: item.city,
      productInterest: item.productInterest,
      source: resolvedSource,
      campaignName: item.campaignName,
      stage: firstStage,
      lead_temperature: 'unclassified',
      temperature: 'unclassified',
      expectedDealValue: 0,
      assignedToUid: validAssigneeUid,
      assignedToName: validAssigneeName,
      notesSummary: item.notesSummary,
      googleLeadId: gLeadId || undefined,
      googleFormId: gFormId || undefined,
      googleCampaignId: gCampaignId || undefined,
      googleAdGroupId: gAdGroupId || undefined,
      googleCreativeId: gCreativeId || undefined,
      utmSource: item.utmSource,
      utmMedium: item.utmMedium,
      utmCampaign: item.utmCampaign,
      utmContent: item.utmContent,
      utmTerm: item.utmTerm,
      gclid: item.gclid,
      consentGiven: item.consentGiven,
      consentText: item.consentText,
      actorName: item.isSynthetic ? `${providerLabel} (Test)` : providerLabel,
      company,
      skipAutoFollowUp: validAssigneeUid === UNASSIGNED_UID,
    });

    runningLeadCount += 1;
    if (gLeadId) knownGoogleLeadIds.add(gLeadId);
    const createdStub = {
      id: newLeadId,
      fullName: item.fullName,
      assignedToUid: validAssigneeUid,
      assignedToName: validAssigneeName,
      phoneNormalized: phoneKey,
      emailNormalized: emailKey,
      googleLeadId: gLeadId || undefined,
    } as Lead;
    if (phoneKey) leadsByPhone.set(phoneKey, createdStub);
    if (emailKey) leadsByEmail.set(emailKey, createdStub);

    result.createdIds.push(newLeadId);
    result.syncedCaptureIds.push(item.captureId);
    result.lastCapturedLead = {
      id: newLeadId,
      providerLeadId: item.providerLeadId,
      fullName: item.fullName,
      capturedAt: item.capturedAt,
    };
  }

  return result;
}



