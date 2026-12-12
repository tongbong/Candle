using Candle.Core.Market;

namespace Candle.Core.Indicators;

/// <summary>
/// Weinstein breakouts, port of the ProRealTime indicator <c>cassures</c> (same rules as the Cassures tab of
/// rs_secteurs.py), meant for weekly bars:
/// <list type="bullet">
/// <item>a breakout is a close above the 30-bar average, or above the highest close of the 26 or 104 bars before,
/// while the previous close was not;</item>
/// <item>validated by a volume peak: volume over the average of the 10 bars before at least the asset's own threshold
/// (mean + 1.2 standard deviations of that ratio over 104 bars, at most 2);</item>
/// <item>or by a sustained volume: 2 bars later, the average volume of the 3 bars at least 1.3 × the average before,
/// and the close still above the level broken;</item>
/// <item>or by a late peak: a resistance breakout without volume that holds above the level, then a volume peak
/// within 6 bars;</item>
/// <item>or by a Wyckoff sign of strength in the 26 bars before a resistance breakout without peak.</item>
/// </list>
/// Every value of a bar depends on that bar and the ones before only, so the replay shows what the trader would have
/// seen: a sustained volume is told on the bar that confirms it, 2 bars after the breakout.
/// </summary>
public static class Breakouts
{
    /// <summary>What validated the breakout of a bar, in <c>signal</c>.</summary>
    public const int Peak = 1, SignOfStrengthBefore = 2, Unconfirmed = 3;

    private const int AverageBars = 30, ShortHigh = 26, LongHigh = 104, VolumeBars = 10, ThresholdBars = 104;
    private const double ThresholdDeviations = 1.2, MaxThreshold = 2;
    private const int StrengthBars = 52, StrengthSlopeBars = 8, StrengthMaxAge = 26;
    private const double StrengthMinRise = 0.04, StrengthRange = 0.6, StrengthMaxSlope = 0.03;
    private const double SustainedRatio = 1.3;
    private const int LateWindow = 6;

    /// <summary>
    /// Lines, one value per bar, null where nothing happens:
    /// <c>resistance</c> highest close of the 26 bars before; <c>average</c> 30-bar average;
    /// <c>signal</c> a breakout, by <see cref="Peak"/>, <see cref="SignOfStrengthBefore"/> or <see cref="Unconfirmed"/>;
    /// <c>level</c> what it broke, 104, 26 (bars of the highest close) or 30 (the average);
    /// <c>volume</c> volume over the average of the 10 bars before, rounded to 0.1, on a breakout;
    /// <c>strengthAge</c> bars since the sign of strength, on a breakout validated by one;
    /// <c>strength</c> 1 on a sign of strength;
    /// <c>sustained</c> on the bar that confirms a sustained volume, the average volume of the 3 bars over the one
    /// before, rounded to 0.1: the breakout is 2 bars before;
    /// <c>late</c> volume ratio of a late peak; <c>waiting</c> bars a resistance breakout has been waiting for its peak.
    /// </summary>
    public static Dictionary<string, decimal?[]> Compute(IReadOnlyList<Bar> bars)
    {
        var n = bars.Count;
        var close = bars.Select(b => (double)b.Close).ToArray();
        var volume = bars.Select(b => (double)b.Volume).ToArray();

        var average = Average(close, AverageBars);
        var r26 = HighestBefore(close, ShortHigh);
        var r104 = HighestBefore(close, LongHigh);

        var ratio = new double[n];
        var volumeAverage = Average(volume, VolumeBars);
        for (var i = 0; i < n; i++)
            ratio[i] = i > 0 && volumeAverage[i - 1] is double before && before > 0 ? volume[i] / before : 1;
        var ratioAverage = Average(ratio, ThresholdBars);
        var ratioDeviation = Deviation(ratio, ThresholdBars);

        var rise = new double[n];
        for (var i = 1; i < n; i++)
            rise[i] = close[i] / close[i - 1] - 1;
        var riseDeviation = Deviation(rise, StrengthBars);
        var lowest26 = LowestBefore(close, ShortHigh);

        var lines = new[] { "resistance", "average", "signal", "level", "volume", "strengthAge", "strength", "sustained", "late", "waiting" }
            .ToDictionary(name => name, _ => new decimal?[n]);
        var breakout = new bool[n];
        var peak = new bool[n];
        var level = new double[n];
        var resistanceBreakout = new bool[n];

        var lastStrength = -1000;
        var waiting = false;
        double waitingLevel = 0;
        var waitingSince = 0;

        for (var i = 0; i < n; i++)
        {
            lines["resistance"][i] = D(r26[i]);
            lines["average"][i] = D(average[i]);

            var crossAverage = i > 0 && Above(close[i], average[i]) && !Above(close[i - 1], average[i - 1]);
            var c26 = i > ShortHigh + 1 && Above(close[i], r26[i]) && !Above(close[i - 1], r26[i - 1]);
            var c104 = i > LongHigh + 1 && Above(close[i], r104[i]) && !Above(close[i - 1], r104[i - 1]);
            breakout[i] = crossAverage || c26 || c104;
            resistanceBreakout[i] = c26 || c104;

            var threshold = i > ThresholdBars + 12
                ? Math.Min(MaxThreshold, ratioAverage[i - 1]!.Value + ThresholdDeviations * ratioDeviation[i - 1]!.Value)
                : MaxThreshold;
            peak[i] = breakout[i] && ratio[i] >= threshold;

            // Sign of strength: a strong rise on a volume peak, high in the range of 26 bars, the average still flat.
            var strength = false;
            if (i > StrengthBars + 2)
            {
                var minRise = Math.Max(StrengthMinRise, 2 * riseDeviation[i - 1]!.Value);
                var (high, low) = (r26[i]!.Value, lowest26[i]!.Value);
                var position = high > low ? (close[i] - low) / (high - low) : 0;
                strength = rise[i] >= minRise && ratio[i] >= threshold && position >= StrengthRange
                    && average[i] is { } now && average[i - StrengthSlopeBars] is { } then && now / then - 1 <= StrengthMaxSlope
                    && close[i] > now;
            }
            var strengthAge = i - lastStrength;
            var bySignOfStrength = resistanceBreakout[i] && !peak[i] && strengthAge <= StrengthMaxAge;
            if (strength)
                lastStrength = i;

            level[i] = c104 ? r104[i]!.Value : c26 ? r26[i]!.Value : average[i] ?? 0;
            var rounded = Round(ratio[i]);
            if (breakout[i])
            {
                lines["signal"][i] = peak[i] ? Peak : bySignOfStrength ? SignOfStrengthBefore : Unconfirmed;
                lines["level"][i] = c104 ? LongHigh : c26 ? ShortHigh : AverageBars;
                lines["volume"][i] = rounded;
                if (!peak[i] && bySignOfStrength)
                    lines["strengthAge"][i] = strengthAge;
            }
            if (strength)
                lines["strength"][i] = 1;

            // Sustained volume, on the breakout of 2 bars before.
            var sustained = false;
            if (i > 15 && breakout[i - 2] && !peak[i - 2])
            {
                var before = volumeAverage[i - 3];
                var ratio3 = before is double b && b > 0 ? (volume[i - 2] + volume[i - 1] + volume[i]) / 3 / b : 0;
                var levelTest = resistanceBreakout[i - 2] ? level[i - 2] : average[i];
                sustained = ratio3 >= SustainedRatio && levelTest is { } broken && close[i] > broken;
                if (sustained)
                    lines["sustained"][i] = Round(ratio3);
            }

            // Late peak: a resistance breakout without peak waits while each close holds above the level.
            if (waiting)
            {
                if (sustained && waitingSince == i - 2)
                    waiting = false;
                else if (close[i] <= waitingLevel)
                    waiting = false;
                else if (ratio[i] >= threshold)
                {
                    lines["late"][i] = rounded;
                    waiting = false;
                }
                else if (i - waitingSince >= LateWindow)
                    waiting = false;
            }
            if (peak[i] || bySignOfStrength)
                waiting = false;
            else if (resistanceBreakout[i])
            {
                waiting = true;
                waitingLevel = level[i];
                waitingSince = i;
            }
            if (waiting)
                lines["waiting"][i] = i - waitingSince;
        }
        return lines;
    }

    /// <summary>Whether a close is above a level that exists; ProRealTime compares with 0 before the level exists.</summary>
    private static bool Above(double close, double? level) => level is { } l ? close > l : close > 0;

    private static decimal Round(double value) => (decimal)Math.Round(value * 10, MidpointRounding.AwayFromZero) / 10;

    private static decimal? D(double? value) => value is { } v ? Math.Round((decimal)v, 6) : null;

    /// <summary>Average of the last <paramref name="period"/> values, the current one included; null before.</summary>
    private static double?[] Average(double[] values, int period)
    {
        var result = new double?[values.Length];
        double sum = 0;
        for (var i = 0; i < values.Length; i++)
        {
            sum += values[i];
            if (i >= period)
                sum -= values[i - period];
            if (i >= period - 1)
                result[i] = sum / period;
        }
        return result;
    }

    /// <summary>Population standard deviation of the last <paramref name="period"/> values, as ProRealTime's STD.</summary>
    private static double?[] Deviation(double[] values, int period)
    {
        var result = new double?[values.Length];
        for (var i = period - 1; i < values.Length; i++)
        {
            var window = values.AsSpan(i - period + 1, period);
            var mean = 0.0;
            foreach (var v in window)
                mean += v;
            mean /= period;
            var variance = 0.0;
            foreach (var v in window)
                variance += (v - mean) * (v - mean);
            result[i] = Math.Sqrt(variance / period);
        }
        return result;
    }

    /// <summary>Highest of the <paramref name="period"/> values before each one; null until there are that many.</summary>
    private static double?[] HighestBefore(double[] values, int period) => Before(values, period, Math.Max);

    private static double?[] LowestBefore(double[] values, int period) => Before(values, period, Math.Min);

    private static double?[] Before(double[] values, int period, Func<double, double, double> pick)
    {
        var result = new double?[values.Length];
        for (var i = period; i < values.Length; i++)
        {
            var value = values[i - period];
            for (var j = i - period + 1; j < i; j++)
                value = pick(value, values[j]);
            result[i] = value;
        }
        return result;
    }
}
