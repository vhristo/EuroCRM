'use client'

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts'
import { formatCurrency } from '@/utils/formatters'

interface ChartDataItem {
  name: string
  value: number
  value2?: number
}

interface SalesChartProps {
  data: ChartDataItem[]
  title?: string
  barKey?: string
  barKey2?: string
  label?: string
  label2?: string
  barColor?: string
  barColor2?: string
  currency?: string
  height?: number
}

export default function SalesChart({
  data,
  barKey = 'value',
  barKey2,
  label = 'Revenue',
  label2 = 'Projected',
  barColor = '#2563eb',
  barColor2 = '#93c5fd',
  currency = 'EUR',
  height = 300,
}: SalesChartProps) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 5, right: 5, left: 0, bottom: 5 }}>
        <CartesianGrid vertical={false} stroke="#e2e8f0" />
        <XAxis
          dataKey="name"
          fontSize={12}
          tick={{ fill: '#475569' }}
          tickLine={false}
          axisLine={{ stroke: '#cbd5e1' }}
        />
        <YAxis
          fontSize={12}
          width={80}
          tick={{ fill: '#475569' }}
          tickLine={false}
          axisLine={false}
          tickFormatter={(val: number) => formatCurrency(val, currency, undefined, 0)}
        />
        <Tooltip
          cursor={{ fill: '#f1f5f9' }}
          contentStyle={{ borderRadius: 8, border: '1px solid #e2e8f0' }}
          formatter={(val) => formatCurrency(Number(val ?? 0), currency)}
        />
        {barKey2 && (
          <Legend
            wrapperStyle={{ fontSize: 13 }}
            formatter={(text) => <span style={{ color: '#475569' }}>{text}</span>}
          />
        )}
        <Bar
          dataKey={barKey}
          fill={barColor}
          radius={[4, 4, 0, 0]}
          name={label}
          maxBarSize={48}
        />
        {barKey2 && (
          <Bar
            dataKey={barKey2}
            fill={barColor2}
            radius={[4, 4, 0, 0]}
            name={label2}
            maxBarSize={48}
          />
        )}
      </BarChart>
    </ResponsiveContainer>
  )
}
