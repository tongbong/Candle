namespace Candle.Core.Patterns;

/// <summary>Shape of a figure, from the slopes of its line of highs and of its support.</summary>
public enum ChartPatternKind
{
    /// <summary>A falling line of highs without a support of at least 3 lows.</summary>
    DescendingLine,
    Rectangle,
    AscendingTriangle,
    DescendingTriangle,
    SymmetricalTriangle,
    DescendingChannel,
    FallingWedge,
    Broadening,
}

/// <summary>A point of a figure: the bar it falls on (index in the series analysed) and a price.</summary>
public sealed record PatternPoint(int Index, DateTimeOffset Time, double Price);

/// <summary>A straight segment between two points.</summary>
public sealed record PatternSegment(PatternPoint Start, PatternPoint End);

/// <summary>
/// A falling line of highs, with its support if it has one, and what followed its breakout.
/// </summary>
/// <param name="Resistance">From the first high to the breakout, or to the last bar while the figure is forming.</param>
/// <param name="ResistanceContacts">Highs on the line.</param>
/// <param name="Support">Line of lows, up to the end of <paramref name="Resistance"/>; null below 3 lows.</param>
/// <param name="SupportContacts">Lows on the support.</param>
/// <param name="Breakout">First close above the line, at that close; null while the figure is forming.</param>
/// <param name="Extension">The line carried on after the breakout, over the bars watched for pullbacks.</param>
/// <param name="Pullbacks">Returns to the line after moving away from it, at the lowest low of each return.</param>
/// <param name="Failure">Close back under the line, which ends the figure.</param>
public sealed record ChartPattern(
    ChartPatternKind Kind,
    PatternSegment Resistance,
    IReadOnlyList<PatternPoint> ResistanceContacts,
    PatternSegment? Support,
    IReadOnlyList<PatternPoint> SupportContacts,
    PatternPoint? Breakout,
    PatternSegment? Extension,
    IReadOnlyList<PatternPoint> Pullbacks,
    PatternPoint? Failure)
{
    public bool IsForming => Breakout is null;
}

/// <summary>
/// Settings of the detection. The defaults are the weekly ones; <see cref="Daily"/> and <see cref="Monthly"/>
/// are calibrated for their unit (ProRealTime indicator and figures.py PROFILS, 4 December 2026). Prices are
/// compared as fractions (0.02 = 2 %), slopes in % per bar.
/// </summary>
/// <param name="ZigzagThreshold">Move that confirms a high of the zigzag.</param>
/// <param name="MaxAge">Bars from the first high of a line to its breakout, at most.</param>
/// <param name="Recent">Bars watched after a breakout; with <paramref name="AllPatterns"/> off, how recent it must be.</param>
/// <param name="MinContacts">Highs needed on a line.</param>
/// <param name="MaxPatterns">Figures kept, at most.</param>
/// <param name="Lookback">Bars analysed, counted back from the last; the whole series when null.</param>
/// <param name="AllPatterns">Every figure of the history, or only the best one forming or broken recently.</param>
/// <param name="CloseTolerance">How far a close may go beyond a line before it no longer holds.</param>
/// <param name="HighTolerance">Distance of a high from the line of highs for a contact.</param>
/// <param name="LowTolerance">Distance of a low from the support for a contact.</param>
/// <param name="LowWindow">A local low is the lowest of this many bars on each side.</param>
/// <param name="SupportLead">Bars before the first high where the support may start.</param>
/// <param name="FlatSlope">Slope, in % per bar, under which a line is flat.</param>
/// <param name="ParallelSlopes">Gap between slopes, in % per bar, under which the lines make a channel.</param>
/// <param name="PullbackDistance">Move above the line after the breakout before a return to it is a pullback.</param>
/// <param name="PullbackZone">Distance from the line of the low of a pullback.</param>
/// <param name="FailureMargin">Close under the line that makes the figure fail.</param>
public sealed record ChartPatternSettings(
    double ZigzagThreshold = 0.07,
    int MaxAge = 52,
    int Recent = 40,
    int MinContacts = 3,
    int MaxPatterns = 25,
    int? Lookback = 520,
    bool AllPatterns = true,
    double CloseTolerance = 0.01,
    double HighTolerance = 0.02,
    double LowTolerance = 0.025,
    int LowWindow = 2,
    int SupportLead = 26,
    double FlatSlope = 0.15,
    double ParallelSlopes = 0.2,
    double PullbackDistance = 0.06,
    double PullbackZone = 0.04,
    double FailureMargin = 0.03)
{
    public static ChartPatternSettings Weekly { get; } = new();

    /// <summary>
    /// Thresholds follow the volatility of a day, durations the number of days: a 5 % zigzag and tolerances
    /// ×0.6 best balance finding the weekly breakouts and noise; failure at 4 %.
    /// </summary>
    public static ChartPatternSettings Daily { get; } = new(
        ZigzagThreshold: 0.05, MaxAge: 260, Recent: 200, Lookback: 1000,
        CloseTolerance: 0.006, HighTolerance: 0.012, LowTolerance: 0.015, LowWindow: 5, SupportLead: 130,
        FlatSlope: 0.03, ParallelSlopes: 0.04, FailureMargin: 0.04);

    /// <summary>The settings of the monthly backtest, with a looser support and thresholds ×2.3 after the breakout.</summary>
    public static ChartPatternSettings Monthly { get; } = new(
        ZigzagThreshold: 0.15, MaxAge: 60, Recent: 18,
        LowTolerance: 0.04, LowWindow: 1, FlatSlope: 0.65, ParallelSlopes: 0.87,
        PullbackDistance: 0.14, PullbackZone: 0.09, FailureMargin: 0.07);

    /// <summary>The calibrated settings of a unit: "1d", "1w" or "1mo".</summary>
    public static ChartPatternSettings For(string interval) => interval switch
    {
        "1d" => Daily,
        "1w" => Weekly,
        "1mo" => Monthly,
        _ => throw new ArgumentException($"Pas de réglages de figures pour l'unité {interval}."),
    };

    public void Validate()
    {
        if (ZigzagThreshold is <= 0 or >= 1)
            throw new ArgumentException("Le seuil du zigzag doit être compris entre 0 et 100 %.");
        if (MaxAge < 2 || Recent < 1 || MinContacts < 2 || MaxPatterns < 1 || Lookback is < 24 || LowWindow < 1 || SupportLead < 0
            || CloseTolerance < 0 || HighTolerance < 0 || LowTolerance < 0 || FlatSlope < 0 || ParallelSlopes < 0
            || PullbackDistance < 0 || PullbackZone < 0 || FailureMargin is < 0 or >= 1)
            throw new ArgumentException("Réglages des figures invalides.");
    }
}
