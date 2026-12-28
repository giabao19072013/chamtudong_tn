import React from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ChartBlock } from '../types/models';

const PALETTE = ['#0F2744', '#1D4ED8', '#3B82F6', '#64748B', '#0284C7', '#94A3B8'];

export const ChartPreview: React.FC<{ chart: ChartBlock; height?: number }> = ({ chart, height = 210 }) => {
  return (
    <div className="w-full rounded-lg border border-slate-200 bg-white p-3">
      <div style={{ width: '100%', height }}>
        <ResponsiveContainer width="100%" height="100%">
          {chart.type === 'bar' ? (
            <BarChart data={chart.data} margin={{ top: 12, right: 12, left: -12, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#334155' }} />
              <YAxis tick={{ fontSize: 11, fill: '#334155' }} />
              <Tooltip
                contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #E2E8F0' }}
                formatter={(val) => [`${String(val ?? '')}${chart.unit ? ` ${chart.unit}` : ''}`, 'Giá trị']}
              />
              <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={48}>
                {chart.data.map((_, idx) => (
                  <Cell key={idx} fill={idx % 2 === 0 ? '#0F2744' : '#475569'} />
                ))}
              </Bar>
            </BarChart>
          ) : chart.type === 'line' ? (
            <LineChart data={chart.data} margin={{ top: 12, right: 12, left: -12, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#334155' }} />
              <YAxis tick={{ fontSize: 11, fill: '#334155' }} />
              <Tooltip
                contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #E2E8F0' }}
              />
              <Line type="monotone" dataKey="value" stroke="#0F2744" strokeWidth={2.5} dot={{ r: 4, fill: '#1D4ED8' }} />
            </LineChart>
          ) : (
            <PieChart>
              <Pie
                data={chart.data}
                dataKey="value"
                nameKey="label"
                cx="50%"
                cy="50%"
                outerRadius={Math.min(72, height * 0.34)}
                label={({ name, percent }) => `${name}: ${Math.round((percent || 0) * 100)}%`}
              >
                {chart.data.map((_, idx) => (
                  <Cell key={idx} fill={PALETTE[idx % PALETTE.length]} />
                ))}
              </Pie>
              <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #E2E8F0' }} />
            </PieChart>
          )}
        </ResponsiveContainer>
      </div>
      {chart.title && (
        <p className="mt-1.5 text-center font-serif text-xs italic text-slate-600">{chart.title}</p>
      )}
    </div>
  );
};
