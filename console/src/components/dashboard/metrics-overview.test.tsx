import userEvent from '@testing-library/user-event';

import { DailyTrend } from './metrics-overview';

import { render, screen } from '@/test/test-utils';

const providerProps = { useRealTranslations: true, namespaces: ['common', 'dashboard'] };
const trend = [
  { date: '2026-03-01', total: 50, errors: 1 },
  { date: '2026-02-28', total: 75, errors: 3 },
];

describe('DailyTrend', () => {
  it('orders the UTC dates, selects today and changes the totals with the keyboard', async () => {
    const user = userEvent.setup();
    render(<DailyTrend trend={trend} />, { providerProps });
    const radios = screen.getAllByRole('radio');
    expect(radios[0]).toHaveAccessibleName(/28 feb/);
    expect(radios[1]).toHaveAccessibleName(/1 mar/);
    expect(radios[1]).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('50 evaluaciones');
    await user.tab();
    await user.keyboard('{ArrowLeft}');
    expect(radios[0]).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('75 evaluaciones');
    expect(screen.getByRole('status')).toHaveTextContent(/Errores 3 \(4\s*%\)/);
    expect(trend[0].total).toBe(50);
  });

  it('does not invent a percentage or a trend for an empty period', () => {
    render(<DailyTrend trend={[{ date: '2026-03-01', total: 0, errors: 0 }]} />, {
      providerProps: { ...providerProps, locale: 'en' },
    });
    expect(screen.getByText('No evaluation data yet')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });
});
