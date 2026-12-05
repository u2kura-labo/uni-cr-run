namespace UniCrCapture.Core;

/// <summary>
/// ジョブのアイコンの絵柄を見分ける。
///
/// リザルト画面のアイコンは、いつも同じ絵が同じ大きさで描かれるので、
/// 16×16 の明るさの並びにして比べるだけで足りる。
/// 実際のスクリーンショットで測ったところ、同じジョブどうしは 1.00、
/// 違うジョブどうしは最大 0.79（赤魔道士と白魔道士）、同じロールの中では最大 0.74（竜騎士と赤魔道士）。
/// 本物は 1.00 で当たるので、いちばん似ているものを選べば取り違えない。
///
/// 21 ジョブ分の見本は BuiltInJobIcons に最初から入れてある。
/// 見本は画像ではなく、この明るさの並び（数字）だけ。
/// </summary>
public static class JobIcons
{
    /// <summary>並びの細かさ。16×16 = 256 個。</summary>
    public const int Size = 16;

    /// <summary>これより似ていれば同じジョブとみなす。</summary>
    public const double SameJob = 0.7;

    /// <summary>
    /// アイコンの見つけ方が 1〜2 画素ずれても当たるように、比べる位置をこれだけ前後にずらして探す。
    /// （実際の画面では、同じアイコンでも四角の端が数画素ずれて見つかることがあった）
    /// </summary>
    private const int Slack = 2;

    /// <summary>
    /// アイコンの見た目を、明るさの並びにする。
    /// 明るさの平均と散らばりをそろえるので、画面の明るさが多少違っても比べられる。
    /// 読めない（のっぺりしている）ときは null。
    /// </summary>
    public static double[]? Signature(IPixelSource? pixels, PixelRect area)
    {
        if (pixels is null || area.Width < Size || area.Height < Size) return null;
        var values = new double[Size * Size];
        for (var gy = 0; gy < Size; gy++)
        for (var gx = 0; gx < Size; gx++)
        {
            var x = (int)(area.X + (gx + 0.5) * area.Width / Size);
            var y = (int)(area.Y + (gy + 0.5) * area.Height / Size);
            if (x < 0 || y < 0 || x >= pixels.Width || y >= pixels.Height) return null;
            var (r, g, b) = pixels.GetPixel(x, y);
            values[gy * Size + gx] = 0.299 * r + 0.587 * g + 0.114 * b;
        }

        var mean = values.Average();
        var variance = values.Sum(v => (v - mean) * (v - mean)) / values.Length;
        var sd = Math.Sqrt(variance);
        if (sd < 3) return null; // 一様な色（アイコンが無い）
        for (var i = 0; i < values.Length; i++) values[i] = (values[i] - mean) / sd;
        return values;
    }

    /// <summary>
    /// 見本にするときの取り方：縦横の長いほうを一辺にした正方形を、見つけた四角の真ん中に置く。
    /// （アイコンは正方形なので、端が少し欠けて見つかっても、正方形に戻して比べる）
    /// </summary>
    public static double[]? Canonical(IPixelSource? pixels, PixelRect area)
    {
        var side = Math.Max(area.Width, area.Height);
        return Signature(pixels, new PixelRect(
            area.X + (area.Width - side) / 2, area.Y + (area.Height - side) / 2, side, side));
    }

    /// <summary>2つの並びの似ている度合い（1.00 が同じ、0 前後が無関係）。</summary>
    public static double Similarity(IReadOnlyList<double> a, IReadOnlyList<double> b)
    {
        if (a.Count != b.Count || a.Count == 0) return 0;
        double sum = 0;
        for (var i = 0; i < a.Count; i++) sum += a[i] * b[i];
        return sum / a.Count;
    }

    /// <summary>覚えているアイコンの中から、いちばん近いジョブを返す（届かなければ null）。</summary>
    public static string? Match(IReadOnlyList<double> signature, IReadOnlyDictionary<string, double[]> known,
        double threshold = SameJob)
    {
        string? best = null;
        var bestScore = threshold;
        foreach (var (job, other) in known)
        {
            var score = Similarity(signature, other);
            if (score <= bestScore) continue;
            bestScore = score;
            best = job;
        }
        return best;
    }

    /// <summary>
    /// 画面の中のアイコンが、どのジョブかを見分ける。
    ///
    /// 見つけた四角を正方形にして、位置を少しずつずらしながら見本と比べ、いちばん似ているジョブを返す。
    /// role（下地の色から分かるロール）が分かっていれば、そのロールのジョブの中だけで探す。
    /// 届かなければ null（でたらめに答えない）。
    /// </summary>
    public static string? Identify(IPixelSource? pixels, PixelRect area,
        IEnumerable<KeyValuePair<string, double[]>> known, string? role = null)
    {
        if (pixels is null) return null;
        var candidates = known.Where(k => role is null || RoleOf(k.Key) is not { } r || r == role).ToList();
        if (candidates.Count == 0) return null;
        var side = Math.Max(area.Width, area.Height);
        string? best = null;
        var bestScore = SameJob;
        for (var dx = -(side - area.Width) - Slack; dx <= Slack; dx++)
        for (var dy = -(side - area.Height) - Slack; dy <= Slack; dy++)
        {
            var signature = Signature(pixels, new PixelRect(area.X + dx, area.Y + dy, side, side));
            if (signature is null) continue;
            foreach (var (job, other) in candidates)
            {
                var score = Similarity(signature, other);
                if (score <= bestScore) continue;
                bestScore = score;
                best = job;
            }
        }
        return best;
    }

    /// <summary>ジョブのロール（tank / healer / dps）。知らないジョブは null。</summary>
    public static string? RoleOf(string job) =>
        GameData.Jobs.FirstOrDefault(j => j.Code == job)?.Role switch
        {
            "タンク" => "tank",
            "ヒーラー" => "healer",
            null => null,
            _ => "dps",
        };

    /// <summary>
    /// 見分けに使う見本：最初から入れてあるもの（BuiltInJobIcons）と、ツールが覚えたもの。
    /// 最初から入れてあるジョブは、それを使う（前の版が覚えたものは、アイコンの取り方が違うため）。
    /// </summary>
    public static List<KeyValuePair<string, double[]>> WithBuiltIn(IReadOnlyDictionary<string, double[]>? learned) =>
        BuiltInJobIcons.Icons
            .Concat((learned ?? new Dictionary<string, double[]>()).Where(k => !BuiltInJobIcons.Icons.ContainsKey(k.Key)))
            .ToList();
}
