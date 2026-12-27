'use client'

import { useEffect } from 'react'
import { useForm, Controller } from 'react-hook-form'
import type { z } from 'zod'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  Box,
  Button,
  CircularProgress,
  Divider,
  FormControlLabel,
  Switch,
  TextField,
  Typography,
  Alert,
} from '@mui/material'
import { CreateWorkflowSchema, type CreateWorkflowInput } from '@/lib/validators/workflowSchema'
import type { IWorkflow } from '@/types/workflow'
import TriggerSelector from './TriggerSelector'
import ConditionBuilder from './ConditionBuilder'
import ActionBuilder from './ActionBuilder'

interface WorkflowFormProps {
  initialData?: IWorkflow
  onSubmit: (data: CreateWorkflowInput) => Promise<void>
  isLoading: boolean
  error?: string
  /** For people who may look at a workflow but not change it. */
  readOnly?: boolean
}

const DEFAULT_VALUES: CreateWorkflowInput = {
  name: '',
  description: '',
  trigger: 'deal_created',
  conditions: [],
  actions: [],
  active: true,
}

export default function WorkflowForm({
  initialData,
  onSubmit,
  isLoading,
  error,
  readOnly = false,
}: WorkflowFormProps) {
  const {
    control,
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors },
  } = useForm<z.input<typeof CreateWorkflowSchema>, unknown, CreateWorkflowInput>({
    resolver: zodResolver(CreateWorkflowSchema),
    defaultValues: DEFAULT_VALUES,
  })

  // Populate form when editing existing workflow
  useEffect(() => {
    if (initialData) {
      reset({
        name: initialData.name,
        description: initialData.description ?? '',
        trigger: initialData.trigger,
        conditions: initialData.conditions,
        actions: initialData.actions,
        active: initialData.active,
      })
    }
  }, [initialData, reset])

  const conditions = watch('conditions') ?? []
  const actions = watch('actions')
  const trigger = watch('trigger')

  const conditionErrors = new Set(
    conditions.flatMap((_, index) => {
      const { field, value } = errors.conditions?.[index] ?? {}
      return [field?.message, value?.message].filter((message) => message !== undefined)
    })
  )

  const actionErrors: Record<number, string> = {}
  actions.forEach((_, index) => {
    // react-hook-form types `config` errors as a record of unknown-valued keys
    const configErrors: unknown[] = Object.values(errors.actions?.[index]?.config ?? {})
    const messages = configErrors.flatMap((fieldError) =>
      fieldError && typeof fieldError === 'object' && 'message' in fieldError
        ? [String(fieldError.message)]
        : []
    )
    if (messages.length > 0) actionErrors[index] = messages.join('. ')
  })

  // `sx` and not Tailwind, whose classes do nothing in a dialog (it is outside #__next)
  return (
    <Box
      component="form"
      onSubmit={handleSubmit(onSubmit)}
      sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}
      noValidate
    >
      {error && (
        <Alert severity="error">{error}</Alert>
      )}

      {/* A disabled fieldset disables every field and button in it, except MUI's selects */}
      <Box
        component="fieldset"
        disabled={readOnly}
        sx={{
          display: 'flex',
          flexDirection: 'column',
          gap: 2.5,
          border: 0,
          p: 0,
          m: 0,
          minWidth: 0,
          ...(readOnly && {
            '& .MuiSelect-select': { pointerEvents: 'none' },
            // They add and remove conditions and actions
            '& button': { display: 'none' },
          }),
        }}
      >
        {/* Basic Info */}
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <TextField
            label="Workflow Name"
            fullWidth
            required
            error={!!errors.name}
            helperText={errors.name?.message}
            {...register('name')}
          />

          <TextField
            label="Description (optional)"
            fullWidth
            multiline
            rows={2}
            error={!!errors.description}
            helperText={errors.description?.message}
            {...register('description')}
          />

          <Controller
            name="trigger"
            control={control}
            render={({ field }) => (
              <TriggerSelector
                value={field.value}
                onChange={field.onChange}
                error={!!errors.trigger}
              />
            )}
          />

          <Controller
            name="active"
            control={control}
            render={({ field }) => (
              <FormControlLabel
                control={
                  <Switch
                    checked={field.value}
                    onChange={(e) => field.onChange(e.target.checked)}
                  />
                }
                label="Active"
              />
            )}
          />
        </Box>

        <Divider />

        {/* Conditions */}
        <ConditionBuilder
          conditions={conditions}
          onChange={(updated) => setValue('conditions', updated, { shouldValidate: true })}
        />

        {errors.conditions && (
          <Typography variant="caption" color="error">
            {typeof errors.conditions === 'object' && 'message' in errors.conditions
              ? String(errors.conditions.message)
              : [...conditionErrors].join('. ') || 'Invalid conditions'}
          </Typography>
        )}

        <Divider />

        {/* Actions */}
        <ActionBuilder
          actions={actions}
          onChange={(updated) => setValue('actions', updated, { shouldValidate: true })}
          errors={actionErrors}
        />

        {errors.actions && (
          <Typography variant="caption" color="error">
            {typeof errors.actions === 'object' && 'message' in errors.actions
              ? String(errors.actions.message)
              : 'Check the highlighted actions'}
          </Typography>
        )}

        {/* Current trigger reminder */}
        {trigger && (
          <Typography variant="caption" color="text.secondary">
            This workflow fires on: <strong>{trigger.replace(/_/g, ' ')}</strong>
          </Typography>
        )}
      </Box>

      {!readOnly && (
        <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button
            type="submit"
            variant="contained"
            disabled={isLoading}
            startIcon={isLoading ? <CircularProgress size={16} /> : undefined}
          >
            {initialData ? 'Update Workflow' : 'Create Workflow'}
          </Button>
        </Box>
      )}
    </Box>
  )
}
