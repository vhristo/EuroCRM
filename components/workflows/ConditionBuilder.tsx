'use client'

import {
  Box,
  Button,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Typography,
  type SelectChangeEvent,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import DeleteIcon from '@mui/icons-material/Delete'
import { OwnerSelect } from '@/components/team/OwnerSelect'
import { usePermission } from '@/hooks/usePermission'
import type { IWorkflowCondition, WorkflowConditionOperator } from '@/types/workflow'

const OPERATOR_OPTIONS: { value: WorkflowConditionOperator; label: string }[] = [
  { value: 'equals', label: 'Equals' },
  { value: 'not_equals', label: 'Not Equals' },
  { value: 'contains', label: 'Contains' },
  { value: 'greater_than', label: 'Greater Than' },
  { value: 'less_than', label: 'Less Than' },
  { value: 'is_set', label: 'Is Set' },
  { value: 'is_not_set', label: 'Is Not Set' },
]

const NO_VALUE_OPERATORS: WorkflowConditionOperator[] = ['is_set', 'is_not_set']

/** Comparing people by size or by part of their id makes no sense. */
const OWNER_OPERATORS: WorkflowConditionOperator[] = ['equals', 'not_equals']

const COMMON_FIELDS = [
  { value: 'stage', label: 'Stage' },
  { value: 'previousStage', label: 'Previous Stage' },
  { value: 'status', label: 'Status' },
  { value: 'value', label: 'Deal Value' },
  { value: 'source', label: 'Lead Source' },
  { value: 'form.name', label: 'Web Form Name' },
  { value: 'type', label: 'Activity Type' },
  { value: 'ownerId', label: 'Owner' },
  { value: 'tags', label: 'Tags' },
]

interface ConditionBuilderProps {
  conditions: IWorkflowCondition[]
  onChange: (conditions: IWorkflowCondition[]) => void
}

export default function ConditionBuilder({ conditions, onChange }: ConditionBuilderProps) {
  const canSeeTeam = usePermission('users:read')

  const handleAdd = () => {
    onChange([
      ...conditions,
      { field: '', operator: 'equals', value: '' },
    ])
  }

  const handleRemove = (index: number) => {
    onChange(conditions.filter((_, i) => i !== index))
  }

  const handleFieldChange = (index: number, field: string) => {
    const updated = conditions.map((c, i): IWorkflowCondition => {
      if (i !== index || c.field === field) return c
      // An owner is chosen from a list, so its value means nothing for other fields
      if (field === 'ownerId') {
        const operator = OWNER_OPERATORS.includes(c.operator) ? c.operator : 'equals'
        return { field, operator, value: '' }
      }
      return c.field === 'ownerId' ? { ...c, field, value: '' } : { ...c, field }
    })
    onChange(updated)
  }

  const handleOperatorChange = (index: number, operator: WorkflowConditionOperator) => {
    const updated = conditions.map((c, i) => {
      if (i !== index) return c
      const next: IWorkflowCondition = { ...c, operator }
      if (NO_VALUE_OPERATORS.includes(operator)) {
        delete next.value
      }
      return next
    })
    onChange(updated)
  }

  const handleValueChange = (index: number, value: string) => {
    const updated = conditions.map((c, i) => (i === index ? { ...c, value } : c))
    onChange(updated)
  }

  return (
    <Box>
      <Typography variant="subtitle2" color="text.secondary" gutterBottom>
        Conditions{' '}
        <Typography component="span" variant="caption" color="text.disabled">
          (all must match — leave empty to always run)
        </Typography>
      </Typography>

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mb: 2 }}>
        {conditions.map((condition, index) => (
          <Box key={index} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
            {/* Field */}
            <FormControl size="small" sx={{ minWidth: 160 }}>
              <InputLabel>Field</InputLabel>
              <Select
                value={condition.field}
                label="Field"
                SelectDisplayProps={{ 'aria-label': 'Field' }}
                onChange={(e: SelectChangeEvent) =>
                  handleFieldChange(index, e.target.value)
                }
              >
                {COMMON_FIELDS.map((f) => (
                  <MenuItem key={f.value} value={f.value}>
                    {f.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            {/* Operator */}
            <FormControl size="small" sx={{ minWidth: 150 }}>
              <InputLabel>Operator</InputLabel>
              <Select
                value={condition.operator}
                label="Operator"
                SelectDisplayProps={{ 'aria-label': 'Operator' }}
                onChange={(e: SelectChangeEvent) =>
                  handleOperatorChange(index, e.target.value as WorkflowConditionOperator)
                }
              >
                {OPERATOR_OPTIONS.filter(
                  ({ value }) =>
                    condition.field !== 'ownerId' ||
                    OWNER_OPERATORS.includes(value) ||
                    // Saved before the list was limited
                    value === condition.operator
                ).map((op) => (
                  <MenuItem key={op.value} value={op.value}>
                    {op.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            {/* Value (hidden for is_set / is_not_set) */}
            {!NO_VALUE_OPERATORS.includes(condition.operator) && (
              <Box sx={{ minWidth: 140, flex: 1 }}>
                {condition.field !== 'ownerId' ? (
                  <TextField
                    size="small"
                    fullWidth
                    label="Value"
                    value={condition.value ?? ''}
                    onChange={(e) => handleValueChange(index, e.target.value)}
                  />
                ) : canSeeTeam ? (
                  <OwnerSelect
                    size="small"
                    value={String(condition.value ?? '')}
                    onChange={(ownerId) => handleValueChange(index, ownerId)}
                  />
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    Only managers and administrators can see who.
                  </Typography>
                )}
              </Box>
            )}

            <IconButton
              size="small"
              color="error"
              onClick={() => handleRemove(index)}
              aria-label="Remove condition"
            >
              <DeleteIcon fontSize="small" />
            </IconButton>
          </Box>
        ))}
      </Box>

      <Button
        size="small"
        startIcon={<AddIcon />}
        onClick={handleAdd}
        variant="outlined"
      >
        Add Condition
      </Button>
    </Box>
  )
}
