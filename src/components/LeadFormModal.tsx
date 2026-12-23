import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ExternalLink, X } from 'lucide-react';
import {
  DEFAULT_PIPELINE_STAGES,
  deriveLeadStatusFromStage,
  findDuplicateLeads,
  getConvertedDealValue,
  getExpectedDealValue,
  getLeadTemperature,
  LEAD_SOURCES,
  LEAD_TEMPERATURE_META,
  LEAD_TEMPERATURES,
  type DuplicateMatch,
} from '../lib/validation';
import {
  computeSuggestedFollowUpForTemperature,
  DEFAULT_CRM_TIMEZONE,
  toDateTimeLocalInputValue,
} from '../lib/pipelineAutomation';
import {
  checkLeadDuplicatesInFirestore,
  createLead,
  updateLeadFields,
} from '../services/crmService';
import type {
  Company,
  CompanyMember,
  Lead,
  LeadSource,
  LeadStatus,
  LeadTemperature,
  PreferredContactChannel,
  TenantRole,
} from '../types/crm';
import { UNASSIGNED_NAME, UNASSIGNED_UID } from '../lib/leadImportExport';
import { LeadTemperatureBadge } from './LeadTemperatureBadge';

interface LeadFormModalProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  currentUserName: string;
  members: CompanyMember[];
  existingLeads: Lead[];
  editingLead: Lead | null;
  onClose: () => void;
  onSaved: (savedLeadId?: string) => void;
  onOpenExistingLead: (leadId: string) => void;
}

export function LeadFormModal({
  company,
  role,
  currentUid,
  currentUserName,
  members,
  existingLeads,
  editingLead,
  onClose,
  onSaved,
  onOpenExistingLead,
}: LeadFormModalProps) {
  const isEditing = Boolean(editingLead);
  const canAssignOthers = role === 'client_admin' || role === 'sales_manager';
  const activeMembers = useMemo(() => members.filter((m) => m.status === 'active'), [members]);
  const defaultStage = company.pipelineStages[0] || DEFAULT_PIPELINE_STAGES[0];
  const currency = company.currency || 'INR';

  // All 20 lead fields
  const [fullName, setFullName] = useState(editingLead?.fullName || '');
  const [companyOrOrg, setCompanyOrOrg] = useState(editingLead?.companyOrOrg || '');
  const [phone, setPhone] = useState(editingLead?.phone || '');
  const [alternatePhone, setAlternatePhone] = useState(editingLead?.alternatePhone || '');
  const [email, setEmail] = useState(editingLead?.email || '');
  const [city, setCity] = useState(editingLead?.city || '');
  const [productInterest, setProductInterest] = useState(editingLead?.productInterest || '');
  const [source, setSource] = useState<LeadSource>(editingLead?.source || 'Website');
  const [campaignName, setCampaignName] = useState(editingLead?.campaignName || '');
  const [stage, setStage] = useState(editingLead?.stage || defaultStage);
  // New leads ALWAYS default to 'unclassified' unless explicitly selected
  const [temperature, setTemperature] = useState<LeadTemperature>(
    editingLead ? getLeadTemperature(editingLead) : 'unclassified'
  );
  const [expectedDealValue, setExpectedDealValue] = useState<number>(
    editingLead ? getExpectedDealValue(editingLead) : 0
  );
  const [convertedDealValue, setConvertedDealValue] = useState<number>(
    editingLead ? getConvertedDealValue(editingLead) : 0
  );
  const [assignedToUid, setAssignedToUid] = useState(
    editingLead?.assignedToUid || currentUid
  );
  const timezone = company.timezone || DEFAULT_CRM_TIMEZONE;
  const [nextFollowUpAt, setNextFollowUpAt] = useState(
    toDateTimeLocalInputValue(editingLead?.nextFollowUpAt, timezone)
  );
  const [followUpDateAgreed, setFollowUpDateAgreed] = useState(
    Boolean(editingLead?.followUpDateAgreed)
  );
  const [lastContactedAt, setLastContactedAt] = useState(
    toDateTimeLocalInputValue(editingLead?.lastContactedAt, timezone)
  );
  const [notesSummary, setNotesSummary] = useState(editingLead?.notesSummary || '');
  const [lostReason, setLostReason] = useState(editingLead?.lostReason || '');
  const [status, setStatus] = useState<LeadStatus>(editingLead?.status || 'open');

  // Customer communication preferences & opt-outs
  const [preferredChannel, setPreferredChannel] = useState<PreferredContactChannel>(
    editingLead?.preferredChannel || 'any'
  );
  const [optOutCall, setOptOutCall] = useState(Boolean(editingLead?.optOutCall));
  const [optOutWhatsApp, setOptOutWhatsApp] = useState(Boolean(editingLead?.optOutWhatsApp));
  const [optOutEmail, setOptOutEmail] = useState(Boolean(editingLead?.optOutEmail));
  const [doNotContact, setDoNotContact] = useState(Boolean(editingLead?.doNotContact));

  const [remoteDuplicates, setRemoteDuplicates] = useState<Lead[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const tempSuggestion = useMemo(
    () => computeSuggestedFollowUpForTemperature(temperature, company),
    [temperature, company]
  );

  // Instant in-memory duplicate detection + debounced Firestore lookup
  const localDuplicates = useMemo<DuplicateMatch[]>(
    () =>
      findDuplicateLeads(
        { phone, alternatePhone, email },
        existingLeads,
        editingLead?.id
      ),
    [phone, alternatePhone, email, existingLeads, editingLead?.id]
  );

  useEffect(() => {
    const cleanPhone = phone.replace(/\D/g, '');
    const cleanAlt = alternatePhone.replace(/\D/g, '');
    const cleanEmail = email.trim();
    if (cleanPhone.length < 7 && cleanAlt.length < 7 && !cleanEmail.includes('@')) {
      setRemoteDuplicates([]);
      return;
    }

    const timer = window.setTimeout(() => {
      void checkLeadDuplicatesInFirestore({
        companyId: company.id,
        role,
        uid: currentUid,
        phone,
        alternatePhone,
        email,
        excludeLeadId: editingLead?.id,
      }).then((found) => setRemoteDuplicates(found));
    }, 450);

    return () => window.clearTimeout(timer);
  }, [company.id, role, currentUid, phone, alternatePhone, email, editingLead?.id]);

  const combinedDuplicates = useMemo<DuplicateMatch[]>(() => {
    const byId = new Map<string, DuplicateMatch>();
    for (const match of localDuplicates) {
      byId.set(match.lead.id, match);
    }
    if (remoteDuplicates.length > 0) {
      const fromRemote = findDuplicateLeads(
        { phone, alternatePhone, email },
        remoteDuplicates,
        editingLead?.id
      );
      for (const match of fromRemote) {
        if (!byId.has(match.lead.id)) {
          byId.set(match.lead.id, match);
        }
      }
    }
    return Array.from(byId.values());
  }, [localDuplicates, remoteDuplicates, phone, alternatePhone, email, editingLead?.id]);

  const stageOptions = useMemo(() => {
    const set = new Set(company.pipelineStages.length >= 2 ? company.pipelineStages : DEFAULT_PIPELINE_STAGES);
    if (stage) set.add(stage);
    return Array.from(set);
  }, [company.pipelineStages, stage]);

  const handleStageChange = (nextStage: string) => {
    setStage(nextStage);
    const derived = deriveLeadStatusFromStage(nextStage, status);
    setStatus(derived);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const targetUid = canAssignOthers ? assignedToUid : editingLead?.assignedToUid || currentUid;
      const targetMember = activeMembers.find((m) => (m.uid || m.id) === targetUid);
      const targetName =
        targetMember?.displayName ||
        (targetUid === UNASSIGNED_UID ? UNASSIGNED_NAME : '') ||
        (editingLead && targetUid === editingLead.assignedToUid
          ? editingLead.assignedToName
          : currentUserName);

      if (editingLead) {
        await updateLeadFields(
          company.id,
          editingLead.id,
          {
            fullName,
            companyOrOrg,
            phone,
            alternatePhone,
            email,
            city,
            productInterest,
            source,
            campaignName,
            stage,
            lead_temperature: temperature,
            temperature,
            expectedDealValue,
            dealValueInr: expectedDealValue,
            convertedDealValue,
            ...(canAssignOthers
              ? { assignedToUid: targetUid, assignedToName: targetName }
              : {}),
            nextFollowUpAt,
            followUpDateAgreed,
            lastContactedAt,
            notesSummary,
            lostReason,
            status,
            preferredChannel,
            optOutCall,
            optOutWhatsApp,
            optOutEmail,
            doNotContact,
          },
          {
            previousLead: editingLead,
            actorName: currentUserName,
            company,
            role,
            members,
          }
        );
        onSaved(editingLead.id);
      } else {
        const newId = await createLead(company.id, company.leadCount, {
          fullName,
          companyOrOrg,
          phone,
          alternatePhone,
          email,
          city,
          productInterest,
          source,
          campaignName,
          stage,
          lead_temperature: temperature,
          temperature,
          expectedDealValue,
          dealValueInr: expectedDealValue,
          convertedDealValue,
          assignedToUid: targetUid,
          assignedToName: targetName,
          nextFollowUpAt,
          followUpDateAgreed,
          lastContactedAt,
          notesSummary,
          lostReason,
          status,
          preferredChannel,
          optOutCall,
          optOutWhatsApp,
          optOutEmail,
          doNotContact,
          actorName: currentUserName,
          company,
        });
        onSaved(newId);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save lead.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 max-h-[92vh] overflow-y-auto shadow-xl">
        <div className="flex items-center justify-between pb-4 border-b border-slate-200 mb-5">
          <div>
            <h3 className="font-display text-lg font-semibold text-[#142A48]">
              {isEditing ? 'Edit Lead Details' : 'Add New Lead'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {isEditing
                ? `Updating record ${editingLead?.id}`
                : 'New leads default to Unclassified temperature unless manually set.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 text-slate-400 hover:text-slate-700"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {errorMsg && (
          <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
            {errorMsg}
          </div>
        )}

        {/* Live Duplicate Detection Alert */}
        {combinedDuplicates.length > 0 && (
          <div className="mb-4 p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Potential Duplicate Lead{combinedDuplicates.length > 1 ? 's' : ''} Detected (
                {combinedDuplicates.length})
              </span>
            </div>
            <p className="text-amber-900">
              An existing lead in {company.name} matches this phone number or email. Review before
              saving a duplicate record:
            </p>
            <div className="space-y-1.5">
              {combinedDuplicates.slice(0, 3).map(({ lead: dup, reasons }) => (
                <div
                  key={dup.id}
                  className="flex items-center justify-between gap-2 p-2 rounded-md bg-white border border-amber-200"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-[#142A48]">{dup.fullName}</span>
                      <LeadTemperatureBadge temperature={getLeadTemperature(dup)} compact />
                      <span className="text-[11px] text-amber-800 font-medium">
                        {reasons.join(' · ')}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5">
                      {dup.phone || 'No phone'} · {dup.email || 'No email'} · Stage: {dup.stage} ·
                      Owner: {dup.assignedToName}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenExistingLead(dup.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded hover:bg-slate-100 shrink-0"
                  >
                    <span>Open</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Section 1: Customer Contact Information */}
          <div className="space-y-3">
            <h4 className="text-xs font-semibold text-[#142A48] uppercase tracking-wide">
              Customer Information
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Customer Name *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g., Aditya Deshpande"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Company / Account
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={companyOrOrg}
                  onChange={(e) => setCompanyOrOrg(e.target.value)}
                  placeholder="Organization or Individual"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mobile Number *
                </label>
                <input
                  type="tel"
                  required
                  maxLength={32}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98220 XXXXX"
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Alternative Mobile Number
                </label>
                <input
                  type="tel"
                  maxLength={32}
                  value={alternatePhone}
                  onChange={(e) => setAlternatePhone(e.target.value)}
                  placeholder="Optional secondary number"
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Email Address
                </label>
                <input
                  type="email"
                  maxLength={160}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="customer@domain.in"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  maxLength={80}
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g., Pune, Bengaluru, Mumbai"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Product Interest & Attribution */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <h4 className="text-xs font-semibold text-[#142A48] uppercase tracking-wide">
              Interest & Campaign Attribution
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div className="sm:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Product or Service Interest
                </label>
                <input
                  type="text"
                  maxLength={160}
                  value={productInterest}
                  onChange={(e) => setProductInterest(e.target.value)}
                  placeholder="e.g., Hybrid SUV Top Trim, Orthodontic Aligners, Annual Digital Retainer"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Lead Source
                </label>
                <select
                  value={source}
                  onChange={(e) => setSource(e.target.value as LeadSource)}
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  {LEAD_SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Campaign Name
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={campaignName}
                  onChange={(e) => setCampaignName(e.target.value)}
                  placeholder="e.g., Diwali Test Drive Meta Ads, Google Search Q3"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                />
              </div>
            </div>
          </div>

          {/* Section 3: Qualification, Pipeline & Deal Value */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <h4 className="text-xs font-semibold text-[#142A48] uppercase tracking-wide">
              Temperature, Pipeline & Value
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Lead Temperature
                </label>
                <select
                  value={temperature}
                  onChange={(e) => setTemperature(e.target.value as LeadTemperature)}
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  {LEAD_TEMPERATURES.map((t) => (
                    <option key={t} value={t}>
                      {LEAD_TEMPERATURE_META[t].label} ({LEAD_TEMPERATURE_META[t].colorName})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Sales Stage
                </label>
                <select
                  value={stage}
                  onChange={(e) => handleStageChange(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  {stageOptions.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Deal Outcome
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as LeadStatus)}
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="open">Open</option>
                  <option value="won">Converted / Won</option>
                  <option value="lost">Lost</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Expected Deal Value ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  max={1000000000}
                  value={expectedDealValue}
                  onChange={(e) => setExpectedDealValue(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Converted Deal Value ({currency})
                </label>
                <input
                  type="number"
                  min={0}
                  max={1000000000}
                  value={convertedDealValue}
                  onChange={(e) => setConvertedDealValue(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
              {canAssignOthers ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Assigned Sales Executive
                  </label>
                  <select
                    value={assignedToUid}
                    onChange={(e) => setAssignedToUid(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value={UNASSIGNED_UID}>{UNASSIGNED_NAME} (automation can assign)</option>
                    {activeMembers.map((m) => (
                      <option key={m.id} value={m.uid || m.id}>
                        {m.displayName}
                      </option>
                    ))}
                    {assignedToUid !== UNASSIGNED_UID && !activeMembers.some((m) => (m.uid || m.id) === assignedToUid) && (
                      <option value={assignedToUid}>
                        {editingLead?.assignedToName || currentUserName}
                      </option>
                    )}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Assigned Sales Executive
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={editingLead?.assignedToName || currentUserName}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-600"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Section 4: Follow-up Dates, Lost Reason & Notes */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-700">
                    Next Follow-up ({timezone})
                  </label>
                  {temperature !== 'unclassified' && !followUpDateAgreed && (
                    <button
                      type="button"
                      onClick={() =>
                        setNextFollowUpAt(
                          toDateTimeLocalInputValue(tempSuggestion.dueAtIso, timezone)
                        )
                      }
                      className="text-[11px] font-medium text-[#142A48] hover:underline"
                    >
                      Apply {tempSuggestion.intervalLabel}
                    </button>
                  )}
                </div>
                <input
                  type="datetime-local"
                  value={nextFollowUpAt}
                  onChange={(e) => setNextFollowUpAt(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
                <label className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={followUpDateAgreed}
                    onChange={(e) => setFollowUpDateAgreed(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Customer-agreed date (preserve during temperature automation)</span>
                </label>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Last Contacted Date
                </label>
                <input
                  type="datetime-local"
                  value={lastContactedAt}
                  onChange={(e) => setLastContactedAt(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            {/* Customer Communication Preferences & Opt-Outs */}
            <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#142A48]">
                  Customer Communication Preferences & Opt-Outs
                </span>
                <select
                  aria-label="Preferred contact channel"
                  value={preferredChannel}
                  onChange={(e) => setPreferredChannel(e.target.value as PreferredContactChannel)}
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
                >
                  <option value="any">Preferred: Any Channel</option>
                  <option value="call">Preferred: Phone Call</option>
                  <option value="whatsapp">Preferred: WhatsApp</option>
                  <option value="email">Preferred: Email</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-700">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={optOutCall}
                    onChange={(e) => setOptOutCall(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Do Not Call</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={optOutWhatsApp}
                    onChange={(e) => setOptOutWhatsApp(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Opt-out WhatsApp</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={optOutEmail}
                    onChange={(e) => setOptOutEmail(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Opt-out Email</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-red-700 font-medium">
                  <input
                    type="checkbox"
                    checked={doNotContact}
                    onChange={(e) => setDoNotContact(e.target.checked)}
                    className="rounded border-red-300"
                  />
                  <span>Do Not Contact (Full Opt-Out)</span>
                </label>
              </div>
            </div>

            {(status === 'lost' || stage.toLowerCase().includes('lost') || lostReason) && (
              <div>
                <label className="block text-xs font-medium text-red-800 mb-1">
                  Lost Reason
                </label>
                <input
                  type="text"
                  maxLength={300}
                  value={lostReason}
                  onChange={(e) => setLostReason(e.target.value)}
                  placeholder="e.g., Budget mismatch, Purchased from competitor, Deferred purchase"
                  className="w-full px-3 py-2 text-sm border border-red-200 rounded-lg focus:outline-none focus:border-red-400"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
              <textarea
                rows={3}
                maxLength={1000}
                value={notesSummary}
                onChange={(e) => setNotesSummary(e.target.value)}
                placeholder="Key customer requirements, budget expectations, financing preference, decision timeline..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-60"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {busy ? 'Saving...' : isEditing ? 'Save Changes' : 'Create Lead'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
