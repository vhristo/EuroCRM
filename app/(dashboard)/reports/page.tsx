'use client'

import { useState } from 'react'
import {
  Card,
  CardContent,
  Typography,
  Grid,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
  ToggleButtonGroup,
  ToggleButton,
  Chip,
} from '@mui/material'
import PageHeader from '@/components/layout/PageHeader'
import SalesChart from '@/components/reports/SalesChart'
import {
  useGetPipelineSummaryQuery,
  useGetRevenueForecastQuery,
  useGetLeaderboardQuery,
} from '@/store/api/reportsApi'
import { formatCurrency } from '@/utils/formatters'
import { useStageNames } from '@/hooks/useStageNames'
import { useAuth } from '@/hooks/useAuth'
import { roleSeesAllRecords } from '@/lib/permissions'

export default function ReportsPage() {
  const seesAll = roleSeesAllRecords(useAuth().user?.role)
  const { stages, hasSeveralPipelines, isLoading: stagesLoading } = useStageNames()
  const [leaderboardPeriod, setLeaderboardPeriod] = useState('month')

  const { data: pipelineData, isLoading: pipelineLoading } = useGetPipelineSummaryQuery({})
  const { data: forecastData, isLoading: forecastLoading } = useGetRevenueForecastQuery({ months: 6 })
  const { data: leaderboardData, isLoading: leaderboardLoading } = useGetLeaderboardQuery({ period: leaderboardPeriod })

  // In the order of the pipeline. Stages that no longer exist come last.
  const pipelineChartData = (pipelineData?.stages ?? [])
    .map((s) => ({ ...s, known: stages.get(s.stage) }))
    .sort((a, b) => (a.known?.position ?? Infinity) - (b.known?.position ?? Infinity) || 0)
    .map(({ stage, known, totalValue, weightedValue }) => ({
      name: known && hasSeveralPipelines ? `${known.name} (${known.pipelineName})` : known?.name ?? stage,
      value: totalValue,
      value2: weightedValue,
    }))

  const revenueChartData = [
    ...(forecastData?.wonByMonth.map((m) => ({
      name: m.month,
      value: m.revenue,
    })) ?? []),
  ]

  return (
    <div>
      <PageHeader title="Reports" />

      <Grid container spacing={3}>
        {/* Pipeline Summary */}
        <Grid item xs={12}>
          <Card>
            <CardContent>
              <Typography variant="h6" className="mb-4">Pipeline Summary</Typography>
              {pipelineLoading || stagesLoading ? (
                <Typography color="text.secondary">Loading...</Typography>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
                    <div className="bg-gray-50 rounded-lg p-4">
                      <Typography variant="h4" sx={{ fontSize: '1.5rem' }}>
                        {pipelineData?.totals.totalDeals ?? 0}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">Open Deals</Typography>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-4">
                      <Typography variant="h4" sx={{ fontSize: '1.5rem' }}>
                        {formatCurrency(pipelineData?.totals.totalValue ?? 0)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">Total Value</Typography>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-4">
                      <Typography variant="h4" sx={{ fontSize: '1.5rem' }}>
                        {formatCurrency(pipelineData?.totals.totalWeightedValue ?? 0)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">Weighted Value</Typography>
                    </div>
                  </div>
                  <SalesChart
                    data={pipelineChartData}
                    barKey="value"
                    barKey2="value2"
                    label="Total value"
                    label2="Weighted value"
                    height={350}
                  />
                </>
              )}
            </CardContent>
          </Card>
        </Grid>

        {/* Revenue History */}
        <Grid item xs={12} md={6}>
          <Card>
            <CardContent>
              <Typography variant="h6" className="mb-4">Revenue (Won Deals)</Typography>
              {forecastLoading ? (
                <Typography color="text.secondary">Loading...</Typography>
              ) : (
                <SalesChart data={revenueChartData} barColor="#16a34a" height={300} />
              )}
            </CardContent>
          </Card>
        </Grid>

        {/* Forecast */}
        <Grid item xs={12} md={6}>
          <Card>
            <CardContent>
              <Typography variant="h6" className="mb-4">Revenue Forecast</Typography>
              {forecastLoading ? (
                <Typography color="text.secondary">Loading...</Typography>
              ) : forecastData?.forecast.length ? (
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Month</TableCell>
                      <TableCell align="right">Deals</TableCell>
                      <TableCell align="right">Total Value</TableCell>
                      <TableCell align="right">Projected</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {forecastData.forecast.map((row) => (
                      <TableRow key={row.month}>
                        <TableCell>{row.month}</TableCell>
                        <TableCell align="right">{row.count}</TableCell>
                        <TableCell align="right">{formatCurrency(row.totalValue)}</TableCell>
                        <TableCell align="right">{formatCurrency(row.projectedRevenue)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <Typography color="text.secondary">No forecast data available</Typography>
              )}
            </CardContent>
          </Card>
        </Grid>

        {/* Leaderboard */}
        <Grid item xs={12}>
          <Card>
            <CardContent>
              <div className="flex items-center justify-between mb-4">
                <Typography variant="h6">{seesAll ? 'Sales Leaderboard' : 'Your Sales'}</Typography>
                <ToggleButtonGroup
                  value={leaderboardPeriod}
                  exclusive
                  onChange={(_e, val) => val && setLeaderboardPeriod(val)}
                  size="small"
                >
                  <ToggleButton value="week">Week</ToggleButton>
                  <ToggleButton value="month">Month</ToggleButton>
                  <ToggleButton value="quarter">Quarter</ToggleButton>
                  <ToggleButton value="year">Year</ToggleButton>
                </ToggleButtonGroup>
              </div>
              {leaderboardLoading ? (
                <Typography color="text.secondary">Loading...</Typography>
              ) : leaderboardData?.leaderboard.length ? (
                <Table>
                  <TableHead>
                    <TableRow>
                      {seesAll && <TableCell>Rank</TableCell>}
                      <TableCell>Name</TableCell>
                      <TableCell align="right">Won Deals</TableCell>
                      <TableCell align="right">Revenue</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {leaderboardData.leaderboard.map((entry) => (
                      <TableRow key={entry.userId}>
                        {seesAll && (
                          <TableCell>
                            <Chip
                              label={`#${entry.rank}`}
                              size="small"
                              color={entry.rank <= 3 ? 'primary' : 'default'}
                            />
                          </TableCell>
                        )}
                        <TableCell>
                          <div>
                            <Typography variant="body2" fontWeight={600}>{entry.name}</Typography>
                            <Typography variant="caption" color="text.secondary">{entry.email}</Typography>
                          </div>
                        </TableCell>
                        <TableCell align="right">{entry.wonDeals}</TableCell>
                        <TableCell align="right">{formatCurrency(entry.totalRevenue)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <Typography color="text.secondary">No data for this period</Typography>
              )}
            </CardContent>
          </Card>
        </Grid>
      </Grid>
    </div>
  )
}
