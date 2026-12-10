import React from 'react';
import { LEAD_TEMPERATURE_META, normalizeLeadTemperature } from '../lib/validation';
import type { LeadTemperature } from '../types/crm';

interface LeadTemperatureBadgeProps {
  temperature?: LeadTemperature | string | null;
  compact?: boolean;
  showTooltip?: boolean;
}

export function LeadTemperatureBadge({
  temperature,
  compact = false,
  showTooltip = true,
}: LeadTemperatureBadgeProps) {
  const normalized = normalizeLeadTemperature(temperature);
  const meta = LEAD_TEMPERATURE_META[normalized];

  return (
    <span
      title={showTooltip ? `${meta.label} (${meta.colorName}): ${meta.description}` : undefined}
      className={`inline-flex items-center gap-1.5 border font-medium whitespace-nowrap rounded-md ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
      } ${meta.badgeClass}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotClass}`} aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}
