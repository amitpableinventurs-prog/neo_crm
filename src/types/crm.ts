import type { Timestamp } from '../lib/db/firestore';

export type TenantRole = 'client_admin' | 'sales_manager' | 'sales_executive';
export type UserRole = 'super_admin' | TenantRole;

export type CompanyStatus = 'active' | 'suspended';
export type SubscriptionStatus =
  | 'trial'
  | 'active'
  | 'expiring_soon'
  | 'expired'
  | 'suspended'
  | 'past_due';
export type PaymentStatus = 'paid' | 'pending' | 'overdue' | 'trial' | 'waived';
export type MemberStatus = 'active' | 'invited' | 'inactive';
export type InviteStatus = 'pending' | 'claimed' | 'revoked';

export type LeadTemperature = 'unclassified' | 'cold' | 'warm' | 'hot';
export type LeadStatus = 'open' | 'won' | 'lost';
export type LeadSource =
  | 'Meta Ads'
  | 'Google Ads'
  | 'Website'
  | 'Walk-in'
  | 'Referral'
  | 'Phone Inquiry'
  | 'Partner'
  | 'Campaign'
  | 'Other';

export type InteractionChannel = 'call' | 'meeting' | 'email' | 'whatsapp' | 'note' | 'activity';
export type FollowUpType =
  | 'call'
  | 'whatsapp'
  | 'email'
  | 'meeting'
  | 'demo'
  | 'test_drive'
  | 'general_followup'
  | 'proposal'
  | 'check_in';
export type FollowUpStatus = 'pending' | 'completed' | 'cancelled';
export type FollowUpPriority = 'low' | 'medium' | 'high';
export type PreferredContactChannel = 'any' | 'call' | 'whatsapp' | 'email';
export type NotificationType =
  | 'lead_assigned'
  | 'followup_due_today'
  | 'followup_overdue'
  | 'hot_lead_priority'
  | 'hot_lead_overdue'
  | 'automation_alert';

export type LeadFollowUpFilter = 'all' | 'overdue' | 'due_today' | 'upcoming' | 'none';
export type LeadSortField =
  | 'updatedAt'
  | 'createdAt'
  | 'expectedDealValue'
  | 'nextFollowUpAt'
  | 'fullName'
  | 'smartScore';
export type SortDirection = 'asc' | 'desc';
export type LeadStatusFilter = 'all' | 'open' | 'won' | 'lost';

export type DashboardDatePreset =
  | 'today'
  | 'yesterday'
  | 'last_7_days'
  | 'last_30_days'
  | 'this_month'
  | 'last_month'
  | 'custom'
  | 'all_time';

export interface DashboardFilters {
  datePreset: DashboardDatePreset;
  customFrom: string;
  customTo: string;
  executiveUid: string;
  source: 'all' | LeadSource;
  campaign: string;
}

export type ReportTypeId =
  | 'daily_leads'
  | 'monthly_sales'
  | 'employee_performance'
  | 'lead_temperature'
  | 'lead_source'
  | 'followup_productivity'
  | 'lost_reasons'
  | 'converted_sales_value';

export interface ReportFilters {
  datePreset: DashboardDatePreset;
  customFrom: string;
  customTo: string;
  executiveUid: string;
  source: 'all' | LeadSource;
  campaign: string;
  temperature: 'all' | LeadTemperature;
  stage: string;
}

export interface LeadDrillDownPreset {
  label: string;
  appliedAt: number;
  dateFrom?: string;
  dateTo?: string;
  executiveUid?: string;
  temperature?: 'all' | LeadTemperature;
  status?: LeadStatusFilter;
  stage?: string;
  source?: 'all' | LeadSource;
  campaign?: string;
  followUpStatus?: LeadFollowUpFilter;
}

export type NavSection =
  | 'dashboard'
  | 'workforce'
  | 'attendance'
  | 'visits'
  | 'leads'
  | 'pipeline'
  | 'followups'
  | 'team'
  | 'reports'
  | 'automation'
  | 'integrations'
  | 'settings'
  | 'profile';

export type AuditTargetType = 'company' | 'member' | 'subscription' | 'security';
export type CompanyAuditTargetType =
  | 'branding'
  | 'pipeline'
  | 'member'
  | 'invite'
  | 'settings'
  | 'import'
  | 'integration'
  | 'privacy'
  | 'workforce'
  | 'attendance'
  | 'field_visit'
  | 'automation';
export type CurrencyCode = 'INR' | 'USD' | 'AED' | 'GBP' | 'EUR' | 'SGD';
export type AllowedImageMime = '' | 'image/png' | 'image/jpeg' | 'image/webp';

export type LeadImportField =
  | 'fullName'
  | 'phone'
  | 'alternatePhone'
  | 'email'
  | 'city'
  | 'productInterest'
  | 'source'
  | 'campaignName'
  | 'assignedExecutive'
  | 'lead_temperature'
  | 'stage'
  | 'nextFollowUpAt'
  | 'notesSummary'
  | 'expectedDealValue';

export type ImportFileFormat = 'csv' | 'xlsx' | 'google_sheets';
export type ImportDuplicateMode = 'skip' | 'update_selected';
export type ImportAssignmentMode = 'selected_executive' | 'unassigned' | 'mapped_column';

export type ExportPreset =
  | 'all_permitted'
  | 'filtered'
  | 'executive'
  | 'cold'
  | 'warm'
  | 'hot'
  | 'converted';

export type ExportFormat = 'csv' | 'xlsx';

export interface PlatformAdmin {
  uid: string;
  email: string;
  displayName: string;
  active: boolean;
  createdAt?: Timestamp | string | null;
}

export interface UserMembership {
  uid: string;
  email: string;
  displayName: string;
  companyId: string;
  role: TenantRole;
  status: 'active' | 'inactive';
  inviteId: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface CompanyInvite {
  inviteId: string;
  email: string;
  displayName: string;
  designation: string;
  phone?: string;
  joiningDate?: string;
  companyId: string;
  companyName?: string;
  role: TenantRole;
  employeeWorkType?: EmployeeWorkType;
  employeeCode?: string;
  reportingManagerUid?: string;
  reportingManagerName?: string;
  teamId?: string;
  teamName?: string;
  branchName?: string;
  status: InviteStatus;
  invitedByUid: string;
  claimedByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface PublicBranding {
  companyId: string;
  name: string;
  logoUrl: string;
  faviconUrl: string;
  logoBase64?: string;
  logoMime?: AllowedImageMime;
  faviconBase64?: string;
  faviconMime?: AllowedImageMime;
  brandPrimaryColor: string;
  brandAccentColor: string;
  updatedAt?: Timestamp | string | null;
}

export interface BrandingAssets {
  companyId: string;
  logoBase64: string;
  logoMime: AllowedImageMime;
  faviconBase64: string;
  faviconMime: AllowedImageMime;
  updatedByUid: string;
  updatedAt?: Timestamp | string | null;
}

export interface Company {
  id: string;
  name: string;
  industry: string;
  city: string;
  companyEmail?: string;
  companyPhone?: string;
  timezone?: string;
  currency?: CurrencyCode;
  logoUrl: string;
  faviconUrl?: string;
  brandPrimaryColor: string;
  brandAccentColor: string;
  status: CompanyStatus;
  subscriptionStatus: SubscriptionStatus;
  planName: string;
  renewalDate: string;
  subscriptionStartDate?: string;
  subscriptionExpiryDate?: string;
  subscriptionAmountInr?: number;
  paymentStatus?: PaymentStatus;
  enabledIntegrations?: IntegrationProvider[];
  workforceModuleEnabled?: boolean;
  suspensionReason?: string;
  suspendedAt?: string;
  maxUsers: number;
  activeUserCount: number;
  leadCount: number;
  pipelineStages: string[];
  hotFollowUpHours?: number;
  warmFollowUpDays?: number;
  coldFollowUpDays?: number;
  dataRetentionDays?: number;
  archivedLeadRetentionDays?: number;
  adminEmail: string;
  adminName?: string;
  createdByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export type EmployeeWorkType = 'office_sales' | 'field_sales' | 'hybrid_sales';

export interface CompanyMember {
  id: string;
  companyId: string;
  uid: string;
  email: string;
  displayName: string;
  designation: string;
  phone: string;
  joiningDate?: string;
  role: TenantRole;
  status: MemberStatus;
  employeeWorkType?: EmployeeWorkType;
  employeeCode?: string;
  reportingManagerUid?: string;
  reportingManagerName?: string;
  teamId?: string;
  teamName?: string;
  branchName?: string;
  createdByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface CompanyAuditLog {
  id: string;
  companyId: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  targetType: CompanyAuditTargetType;
  targetId: string;
  summary: string;
  createdAt?: Timestamp | string | null;
}

export interface Lead {
  id: string;
  companyId: string;
  fullName: string;
  companyOrOrg: string;
  email: string;
  phone: string;
  alternatePhone?: string;
  city?: string;
  productInterest?: string;
  source: LeadSource;
  campaignName?: string;
  stage: string;
  lead_temperature?: LeadTemperature;
  temperature: LeadTemperature;
  expectedDealValue?: number;
  convertedDealValue?: number;
  dealValueInr: number;
  assignedToUid: string;
  assignedToName: string;
  nextFollowUpAt: string;
  lastContactedAt?: string;
  notesSummary: string;
  lostReason?: string;
  status: LeadStatus;
  isArchived?: boolean;
  archivedAt?: string;
  phoneNormalized?: string;
  emailNormalized?: string;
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
  createdByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface LeadInteraction {
  id: string;
  companyId: string;
  leadId: string;
  leadAssigneeUid: string;
  channel: InteractionChannel;
  summary: string;
  outcome: string;
  authorUid: string;
  authorName: string;
  createdAt?: Timestamp | string | null;
}

export interface FollowUp {
  id: string;
  companyId: string;
  leadId: string;
  leadName: string;
  assignedToUid: string;
  assignedToName: string;
  dueAt: string;
  type: FollowUpType;
  priority?: FollowUpPriority;
  note: string;
  status: FollowUpStatus;
  dedupeKey?: string;
  autoGenerated?: boolean;
  isCustomerAgreed?: boolean;
  leadTemperature?: LeadTemperature;
  completedAt?: string;
  cancelledReason?: string;
  createdByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface InAppNotification {
  id: string;
  companyId: string;
  recipientUid: string;
  type: NotificationType;
  title: string;
  message: string;
  priority: FollowUpPriority;
  leadId: string;
  leadName: string;
  followUpId?: string;
  isRead: boolean;
  readAt?: string;
  dedupeKey?: string;
  createdByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface ImportHistoryRecord {
  id: string;
  companyId: string;
  fileName: string;
  fileFormat: ImportFileFormat;
  importedByUid: string;
  importedByName: string;
  importedByEmail: string;
  totalRows: number;
  importedCount: number;
  updatedCount: number;
  duplicateCount: number;
  failedCount: number;
  duplicateMode: ImportDuplicateMode;
  updatedFields: string[];
  assignmentMode: ImportAssignmentMode;
  assignedToName: string;
  status: 'completed' | 'partial' | 'failed';
  createdAt?: Timestamp | string | null;
}

export interface PlatformAuditLog {
  id: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  summary: string;
  createdAt?: Timestamp | string | null;
}

export interface ServerSessionResponse {
  authenticated: boolean;
  uid: string;
  email: string;
  emailVerified: boolean;
  isSuperAdmin: boolean;
  membership: UserMembership | null;
  company: Company | null;
  verifiedAt: string;
}

export interface IsolationTestResult {
  checkName: string;
  actor: string;
  targetCompanyId: string;
  expected: string;
  outcome: 'PASSED_DENIED' | 'FAILED_ALLOWED' | 'ERROR';
  httpStatus?: number;
  detail: string;
}

// ============================================================================
// Official Meta Lead Ads Integration Types (Zero secrets ever exposed to UI)
// ============================================================================

export type MetaConnectionStatus = 'setup_required' | 'disconnected' | 'connected' | 'error';
export type MetaAssignmentMode = 'automatic' | 'manual';
export type MetaAutomaticStrategy = 'default_executive' | 'round_robin';

export interface MetaFieldMapping {
  fullName: string;
  phone: string;
  alternatePhone: string;
  email: string;
  city: string;
  productInterest: string;
  notesSummary: string;
}

export interface MetaPageSummary {
  id: string;
  name: string;
  category?: string;
  instagramUsername?: string;
  webhookSubscribed?: boolean;
}

export interface MetaLeadFormQuestion {
  key: string;
  label: string;
  type: string;
}

export interface MetaLeadFormSummary {
  id: string;
  name: string;
  status: string;
  leadsCount?: number;
  questions: MetaLeadFormQuestion[];
}

export interface MetaIntegrationConfig {
  id: string;
  companyId: string;
  provider: 'meta_ads';
  status: MetaConnectionStatus;
  metaUserId: string;
  metaAccountName: string;
  connectedPageId: string;
  connectedPageName: string;
  instagramAccountUsername: string;
  webhookSubscribed: boolean;
  selectedFormId: string;
  selectedFormName: string;
  fieldMapping: MetaFieldMapping;
  assignmentMode: MetaAssignmentMode;
  automaticStrategy: MetaAutomaticStrategy;
  defaultAssigneeUid: string;
  defaultAssigneeName: string;
  lastLeadReceivedAt: string;
  lastLeadName: string;
  lastLeadId: string;
  totalLeadsCaptured: number;
  lastRealTestAt?: string;
  lastRealTestStatus?: string;
  lastSyntheticTestAt?: string;
  lastSyntheticTestStatus?: string;
  updatedByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export type IntegrationProvider = 'meta_ads' | 'google_ads' | 'website_capture';

export type IntegrationEventType =
  | 'live_webhook'
  | 'synthetic_test'
  | 'oauth'
  | 'api_error'
  | 'public_form'
  | 'spam_blocked'
  | 'rate_limited';
export type IntegrationEventStatus =
  | 'processed'
  | 'duplicate_skipped'
  | 'retrying'
  | 'failed'
  | 'resolved';

export interface IntegrationEventLog {
  id: string;
  companyId: string;
  provider: IntegrationProvider;
  eventType: IntegrationEventType;
  status: IntegrationEventStatus;
  providerLeadId: string;
  pageId: string;
  formId: string;
  errorCode: string;
  errorMessage: string;
  retryCount: number;
  isSynthetic: boolean;
  createdByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface CapturedMetaLeadPayload {
  captureId: string;
  companyId: string;
  providerLeadId: string;
  pageId: string;
  formId: string;
  formName: string;
  adId: string;
  adName: string;
  campaignId: string;
  campaignName: string;
  platform: 'facebook' | 'instagram' | 'unknown';
  fullName: string;
  phone: string;
  alternatePhone: string;
  email: string;
  city: string;
  productInterest: string;
  notesSummary: string;
  phoneNormalized: string;
  emailNormalized: string;
  assignedToUid: string;
  assignedToName: string;
  isSynthetic: boolean;
  capturedAt: string;
}

// ============================================================================
// Official Google Ads Lead-Form Webhook & Website Lead Capture Types
// (Zero webhook keys or private secrets ever stored in Firestore or exposed)
// ============================================================================

export type GoogleAdsConnectionStatus =
  | 'not_configured'
  | 'awaiting_verification'
  | 'connected'
  | 'error';

export interface GoogleAdsFieldMapping {
  fullName: string;
  phone: string;
  alternatePhone: string;
  email: string;
  city: string;
  productInterest: string;
  notesSummary: string;
}

export interface GoogleAdsIntegrationConfig {
  id: string;
  companyId: string;
  provider: 'google_ads';
  status: GoogleAdsConnectionStatus;
  endpointId: string;
  keyConfigured: boolean;
  keyHint: string;
  defaultCampaignName: string;
  fieldMapping: GoogleAdsFieldMapping;
  assignmentMode: MetaAssignmentMode;
  automaticStrategy: MetaAutomaticStrategy;
  defaultAssigneeUid: string;
  defaultAssigneeName: string;
  lastSubmissionAt: string;
  lastLeadId: string;
  totalLeadsCaptured: number;
  lastTestAt?: string;
  lastTestStatus?: string;
  updatedByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export type WebsiteCaptureStatus = 'not_configured' | 'ready' | 'connected' | 'disabled';

export interface WebsiteCaptureIntegrationConfig {
  id: string;
  companyId: string;
  provider: 'website_capture';
  status: WebsiteCaptureStatus;
  enabled: boolean;
  formToken: string;
  formLabel: string;
  allowedOrigins: string[];
  requireConsent: boolean;
  honeypotEnabled: boolean;
  defaultCampaignName: string;
  assignmentMode: MetaAssignmentMode;
  automaticStrategy: MetaAutomaticStrategy;
  defaultAssigneeUid: string;
  defaultAssigneeName: string;
  lastSubmissionAt: string;
  lastLeadId: string;
  totalLeadsCaptured: number;
  spamBlockedCount: number;
  rateLimitedCount: number;
  updatedByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface CapturedExternalLeadPayload {
  captureId: string;
  provider: IntegrationProvider;
  source: 'Meta Ads' | 'Google Ads' | 'Website';
  companyId: string;
  providerLeadId: string;
  formId: string;
  formName: string;
  campaignId: string;
  campaignName: string;
  adGroupId?: string;
  creativeId?: string;
  pageId?: string;
  adId?: string;
  adName?: string;
  metaPlatform?: 'facebook' | 'instagram' | 'unknown';
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  gclid?: string;
  consentGiven?: boolean;
  consentText?: string;
  fullName: string;
  phone: string;
  alternatePhone: string;
  email: string;
  city: string;
  productInterest: string;
  notesSummary: string;
  phoneNormalized: string;
  emailNormalized: string;
  assignedToUid: string;
  assignedToName: string;
  isSynthetic: boolean;
  capturedAt: string;
}

// ============================================================================
// Employee Attendance, Workforce Management & Field Sales Tracking Types
// ============================================================================

export type AttendanceStatus =
  | 'present'
  | 'late'
  | 'half_day'
  | 'absent'
  | 'on_leave'
  | 'holiday'
  | 'weekly_off'
  | 'incomplete_attendance'
  | 'pending_review';

export type LocationAvailabilityStatus =
  | 'captured'
  | 'denied'
  | 'unavailable'
  | 'timeout'
  | 'inaccurate'
  | 'not_required';

export type LocationCaptureMode = 'off' | 'optional' | 'required_with_exception';

export interface LocationCapture {
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  capturedAtIso: string;
  status: LocationAvailabilityStatus;
  exceptionReason: string;
  requiresReview: boolean;
}

export interface AttendanceSession {
  id: string;
  companyId: string;
  employeeUid: string;
  employeeName: string;
  employeeCode: string;
  employeeWorkType: EmployeeWorkType;
  reportingManagerUid: string;
  teamId: string;
  branchName: string;
  attendanceDate: string; // YYYY-MM-DD in tenant timezone
  checkInAt?: Timestamp | string | null;
  checkInIso: string;
  checkOutAt?: Timestamp | string | null;
  checkOutIso: string;
  isActive: boolean;
  activeBreakId: string;
  totalBreakMinutes: number;
  grossWorkingMinutes: number;
  netWorkingMinutes: number;
  status: AttendanceStatus;
  isLate: boolean;
  lateMinutes: number;
  checkInLocation: LocationCapture | null;
  checkOutLocation: LocationCapture | null;
  requiresReview: boolean;
  reviewNote: string;
  correctionCount: number;
  lastCorrectionId: string;
  originalCheckInIso: string;
  originalCheckOutIso: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export type BreakType = 'lunch' | 'tea' | 'personal' | 'other';

export interface BreakSession {
  id: string;
  companyId: string;
  attendanceSessionId: string;
  employeeUid: string;
  employeeName: string;
  reportingManagerUid: string;
  teamId: string;
  attendanceDate: string;
  breakType: BreakType;
  startedAt?: Timestamp | string | null;
  startedAtIso: string;
  endedAt?: Timestamp | string | null;
  endedAtIso: string;
  durationMinutes: number;
  isActive: boolean;
  note: string;
  originalStartedAtIso: string;
  originalEndedAtIso: string;
  lastCorrectionId: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export type EmployeeActivityEventType =
  | 'crm_login'
  | 'crm_logout'
  | 'crm_session_activity'
  | 'attendance_check_in'
  | 'attendance_check_out'
  | 'break_start'
  | 'break_end'
  | 'lead_assigned'
  | 'interaction_recorded'
  | 'meeting_scheduled'
  | 'meeting_started'
  | 'meeting_ended'
  | 'meeting_report_submitted'
  | 'temperature_changed'
  | 'followup_completed'
  | 'lead_converted'
  | 'correction_requested'
  | 'correction_reviewed';

export type AuthSessionStatus = '' | 'active' | 'logged_out' | 'expired';

export interface EmployeeActivityEvent {
  id: string;
  companyId: string;
  employeeUid: string;
  employeeName: string;
  reportingManagerUid: string;
  teamId: string;
  activityDate: string; // YYYY-MM-DD in tenant timezone
  eventType: EmployeeActivityEventType;
  summary: string;
  leadId: string;
  leadName: string;
  meetingId: string;
  sessionId: string;
  sessionStatus: AuthSessionStatus;
  sessionExpiresAtIso: string;
  locationLat: number | null;
  locationLng: number | null;
  locationAccuracyMeters: number | null;
  locationStatus: LocationAvailabilityStatus;
  createdAt?: Timestamp | string | null;
}

export type FieldMeetingStatus =
  | 'scheduled'
  | 'in_progress'
  | 'awaiting_remarks'
  | 'completed'
  | 'rescheduled'
  | 'cancelled'
  | 'missed';

export type MeetingPriority = 'low' | 'medium' | 'high' | 'urgent';

export type MeetingOutcome =
  | 'Customer Interested'
  | 'Follow-up Required'
  | 'Quotation Requested'
  | 'Demo Required'
  | 'Negotiation'
  | 'Deal Closed / Converted'
  | 'Not Interested'
  | 'Customer Unavailable'
  | 'Meeting Rescheduled'
  | 'Other';

export interface FieldMeeting {
  id: string;
  companyId: string;
  leadId: string;
  leadName: string;
  customerName: string;
  customerOrganization: string;
  customerPhone: string;
  meetingTitle: string;
  purpose: string;
  locationAddress: string;
  assignedEmployeeUid: string;
  assignedEmployeeName: string;
  assignedByUid: string;
  assignedByName: string;
  reportingManagerUid: string;
  teamId: string;
  branchName: string;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime: string; // HH:mm
  scheduledAtIso: string;
  priority: MeetingPriority;
  status: FieldMeetingStatus;
  isUnscheduled: boolean;
  startedAt?: Timestamp | string | null;
  startedAtIso: string;
  endedAt?: Timestamp | string | null;
  endedAtIso: string;
  durationMinutes: number;
  startLocation: LocationCapture | null;
  endLocation: LocationCapture | null;
  requiresReview: boolean;
  reportId: string;
  reportProcessed: boolean;
  meetingOutcome: MeetingOutcome | '';
  cancellationReason: string;
  rescheduledFromIso: string;
  originalStartedAtIso: string;
  originalEndedAtIso: string;
  lastCorrectionId: string;
  createdByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface MeetingReport {
  id: string;
  companyId: string;
  meetingId: string;
  leadId: string;
  leadName: string;
  employeeUid: string;
  employeeName: string;
  reportingManagerUid: string;
  teamId: string;
  meetingDate: string; // YYYY-MM-DD
  isDraft: boolean;
  submittedAtIso: string;
  customerMet: boolean;
  outcome: MeetingOutcome;
  detailedRemarks: string;
  customerRequirements: string;
  customerObjections: string;
  productServiceDiscussed: string;
  expectedDealValue: number;
  updatedLeadTemperature: LeadTemperature;
  updatedSalesStage: string;
  nextFollowUpDate: string;
  attachmentLabel: string;
  generatedFollowUpId: string;
  generatedInteractionId: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface AttendanceSettings {
  id: string; // 'default'
  companyId: string;
  timezone: string;
  workingDays: number[]; // 0=Sun..6=Sat
  officeStartTime: string; // HH:mm
  officeEndTime: string; // HH:mm
  expectedDailyWorkingHours: number;
  halfDayThresholdHours: number;
  lateGraceMinutes: number;
  expectedBreakMinutes: number;
  absentCutoffTime: string; // HH:mm
  branches: string[];
  defaultEmployeeWorkType: EmployeeWorkType;
  locationCaptureMode: LocationCaptureMode;
  locationMaxAccuracyMeters: number;
  allowFieldExecSelfSchedule: boolean;
  allowManagerApproveCorrections: boolean;
  locationRetentionDays: number;
  activityRetentionDays: number;
  updatedByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export type CorrectionTargetType = 'attendance_session' | 'break_session' | 'field_meeting';
export type CorrectionRequestType =
  | 'missed_check_in'
  | 'missed_check_out'
  | 'incorrect_break_timing'
  | 'incorrect_meeting_timing'
  | 'location_capture_failure'
  | 'other';
export type CorrectionRequestStatus = 'pending' | 'approved' | 'rejected';

export interface AttendanceCorrectionRequest {
  id: string;
  companyId: string;
  employeeUid: string;
  employeeName: string;
  reportingManagerUid: string;
  teamId: string;
  targetType: CorrectionTargetType;
  targetRecordId: string;
  targetDate: string;
  requestType: CorrectionRequestType;
  originalValue: string;
  requestedValue: string;
  approvedValue: string;
  requestedCheckInIso: string;
  requestedCheckOutIso: string;
  reason: string;
  status: CorrectionRequestStatus;
  reviewedByUid: string;
  reviewedByName: string;
  reviewedAtIso: string;
  reviewComment: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface EmployeeTeam {
  id: string;
  companyId: string;
  name: string;
  branchName: string;
  managerUid: string;
  managerName: string;
  description: string;
  createdByUid: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface CompanyHoliday {
  id: string;
  companyId: string;
  date: string; // YYYY-MM-DD
  name: string;
  branchName: string;
  isOptional: boolean;
  createdByUid: string;
  createdAt?: Timestamp | string | null;
}

export type LeaveType = 'casual' | 'sick' | 'earned' | 'unpaid' | 'other';

export interface ApprovedLeaveRecord {
  id: string;
  companyId: string;
  employeeUid: string;
  employeeName: string;
  reportingManagerUid: string;
  teamId: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  leaveType: LeaveType;
  reason: string;
  approvedByUid: string;
  approvedByName: string;
  createdAt?: Timestamp | string | null;
}

export type WorkforceActivityStatus =
  | 'Not Checked In'
  | 'Checked In'
  | 'On Break'
  | 'In Meeting'
  | 'Between Meetings'
  | 'Checked Out';

export type WorkforceReportTypeId =
  | 'daily_attendance'
  | 'monthly_attendance'
  | 'working_hours'
  | 'late_arrival'
  | 'break_duration'
  | 'field_visits'
  | 'meeting_duration'
  | 'meeting_outcome'
  | 'employee_productivity'
  | 'employee_daily_activity'
  | 'field_meeting_conversion';

export interface WorkforceReportFilters {
  dateFrom: string;
  dateTo: string;
  employeeUid: string;
  workType: 'all' | EmployeeWorkType;
  teamId: string;
  managerUid: string;
  branchName: string;
  attendanceStatus: 'all' | AttendanceStatus;
  meetingStatus: 'all' | FieldMeetingStatus;
  meetingOutcome: 'all' | MeetingOutcome;
}

// CRM automation rules (run on the server, see server/automation.ts)
export type AutomationTriggerType =
  | 'lead_created'
  | 'lead_assigned'
  | 'stage_changed'
  | 'temperature_changed'
  | 'lead_stale'
  | 'followup_overdue';

export type AutomationActionType =
  | 'assign_specific'
  | 'assign_round_robin'
  | 'set_temperature'
  | 'move_stage'
  | 'create_followup'
  | 'send_notification'
  | 'add_note';

export type AutomationRecipientMode =
  | 'assignee'
  | 'managers'
  | 'admins'
  | 'specific_member';

export interface AutomationConditions {
  source: 'any' | LeadSource;
  city: string;
  stage: string;
  temperature: 'any' | LeadTemperature;
  minDealValue: number;
  onlyUnassigned: boolean;
  staleDays: number;
  overdueHours: number;
}

export interface AutomationAction {
  type: AutomationActionType;
  targetUid: string;
  targetName: string;
  teamId: string;
  temperature: LeadTemperature;
  stage: string;
  delayHours: number;
  followUpType: FollowUpType;
  priority: FollowUpPriority;
  recipientMode: AutomationRecipientMode;
  titleTemplate: string;
  noteTemplate: string;
}

export interface AutomationRule {
  id: string;
  companyId: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: AutomationTriggerType;
  conditions: AutomationConditions;
  actions: AutomationAction[];
  runCount: number;
  lastRunAtIso: string;
  lastRunSummary: string;
  createdByUid: string;
  createdByName: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export type AutomationLogStatus = 'success' | 'skipped' | 'failed';

export interface AutomationLog {
  id: string;
  companyId: string;
  ruleId: string;
  ruleName: string;
  trigger: AutomationTriggerType;
  leadId: string;
  status: AutomationLogStatus;
  actionsSummary: string;
  skipReason: string;
  createdAt?: Timestamp | string | null;
}
