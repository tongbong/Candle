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

/// <summary>Settings of the detection; the defaults are those advised for weekly bars.</summary>
/// <param name="ZigzagThreshold">Move, as a fraction, that confirms a high of the zigzag.</param>
/// <param name="MaxAge">Bars from the first high of a line to its breakout, at most.</param>
/// <param name="Recent">Bars watched after a breakout; with <paramref name="AllPatterns"/> off, how recent it must be.</param>
/// <param name="MinContacts">Highs needed on a line.</param>
/// <param name="MaxPatterns">Figures kept, at most.</param>
/// <param name="Lookback">Bars analysed, counted back from the last; the whole series when null.</param>
/// <param name="AllPatterns">Every figure of the history, or only the best one forming or broken recently.</param>
public sealed record ChartPatternSettings(
    double ZigzagThreshold = 0.07,
    int MaxAge = 52,
    int Recent = 40,
    int MinContacts = 3,
    int MaxPatterns = 25,
    int? Lookback = 520,
    bool AllPatterns = true)
{
    public void Validate()
    {
        if (ZigzagThreshold is <= 0 or >= 1)
            throw new ArgumentException("Le seuil du zigzag doit être compris entre 0 et 100 %.");
        if (MaxAge < 2 || Recent < 1 || MinContacts < 2 || MaxPatterns < 1 || Lookback is < 24)
            throw new ArgumentException("Réglages des figures invalides.");
    }
}
