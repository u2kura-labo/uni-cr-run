using System.Text.Json;
using UniCrCapture.Core;
using Xunit;

namespace UniCrCapture.Core.Tests;

public class ResultParserTests
{
    private static readonly DateTimeOffset At = new(2026, 9, 22, 21, 14, 3, TimeSpan.FromHours(9));

    private static ParseResult Parse(FakeScreen screen, string? selfName = "Muxwex Oxbramble", string? selfJob = null) =>
        ResultParser.Parse(screen.Words, screen, new ParseOptions
        {
            SelfName = selfName,
            SelfJob = selfJob,
            CapturedAt = At,
            SourceFile = "cap_20260922_211403.png",
        });

    [Fact]
    public void ReadsTheWholeResultScreen()
    {
        var r = Parse(FakeScreen.Build(), selfJob: "SGE");

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Empty(r.Warnings);
        var m = r.Match!;
        Assert.Equal(1, m.V);
        Assert.Equal("2026-09-22T21:14:03+09:00", m.Ts);
        Assert.Equal("14:04", m.Duration);
        Assert.Equal("ダイヤモンド5★★★", m.Rank?.Before);
        Assert.Equal("ダイヤモンド4★★☆", m.Rank?.After);

        Assert.Equal("win", m.Teams["astra"].Result);
        Assert.Equal(50.1, m.Teams["astra"].Progress);
        Assert.Equal((18, 16, 54), (m.Teams["astra"].K, m.Teams["astra"].D, m.Teams["astra"].A));
        Assert.Equal("lose", m.Teams["umbra"].Result);
        Assert.Equal(50.0, m.Teams["umbra"].Progress);
        Assert.Equal((16, 18, 49), (m.Teams["umbra"].K, m.Teams["umbra"].D, m.Teams["umbra"].A));

        Assert.Equal(10, m.Players.Count);
        var expected = FakeScreen.RealMatch();
        for (var i = 0; i < 10; i++)
        {
            var (e, p) = (expected[i], m.Players[i]);
            Assert.Equal(e.Team, p.Team);
            Assert.Equal(e.Name, p.Name);
            Assert.Equal(e.World, p.World);
            Assert.Equal(e.Tier, p.Tier);
            Assert.Equal((e.K, e.D, e.A), (p.K, p.D, p.A));
            Assert.Equal((e.Dmg, e.Taken, e.Heal), (p.Dmg, p.Taken, p.Heal));
            Assert.Equal(e.Crystal, p.Crystal);
            Assert.Equal(e.Self, p.Self);
        }
        Assert.Equal("SGE", m.Players[2].Job);
        Assert.Null(m.Players[0].Job);
    }

    [Fact]
    public void FindsSelfByRowHighlightWhenNameIsNotSet()
    {
        var r = Parse(FakeScreen.Build(), selfName: null);
        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal("Muxwex Oxbramble", r.Match!.Players.Single(p => p.Self).Name);
    }

    [Fact]
    public void ToleratesTypicalOcrQuirks()
    {
        var screen = FakeScreen.Build(opt: new FakeScreen.Options
        {
            KdaHeaders = false,          // 1文字の見出しを読み落とす
            SplitNumbersAtComma = true,  // 1,324,585 → "1,324" ",585"
            MisreadLongVowel = true,     // ダメージ → ダメ一ジ
            DotInClock = true,           // 6:55 → 6.55
            NoiseFromJobIcons = true,    // ジョブアイコンが記号として読まれる
        });
        var r = Parse(screen);

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Empty(r.Warnings);
        var expected = FakeScreen.RealMatch();
        Assert.Equal(expected.Select(e => (e.Name, e.K, e.D, e.A, e.Dmg, e.Crystal)),
            r.Match!.Players.Select(p => (p.Name, p.K, p.D, p.A, p.Dmg, p.Crystal ?? "")));
    }

    /// <summary>
    /// 実際に起きた読み落とし：チーム欄の K/D/A 合計が読めず、WIN も読めず、LOSE だけ読めた画面。
    /// 合計が読めないだけで勝敗まで捨ててしまうと、試合ごと保存できなくなる。
    /// </summary>
    [Fact]
    public void DecidesWinLoseFromTheLoseWordAloneWhenTeamTotalsAreUnreadable()
    {
        var screen = FakeScreen.Build(opt: new FakeScreen.Options
        {
            NoWinWord = true,
            Headline = null, // 見出しも読めないので、LOSE の語だけが手がかり
            AstraKda = "ロ:ロ ロ:ロ ロ:ロ",
            UmbraKda = "ロ:ロ ロ:ロ ロ:ロ",
        });
        var r = Parse(screen);

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal("win", r.Match!.Teams["astra"].Result);
        Assert.Equal("lose", r.Match.Teams["umbra"].Result);
        // 合計の欄が読めなくても、各プレイヤーを足せば同じ数になる（わざわざ知らせない）
        Assert.Empty(r.Warnings);
        Assert.Equal((18, 16, 54), (r.Match.Teams["astra"].K, r.Match.Teams["astra"].D, r.Match.Teams["astra"].A));
    }

    /// <summary>
    /// 実際に起きた読み落とし：K と D の列が1桁ずつ離れて並ぶため、画面ぜんぶを1枚で渡すと
    /// 10行ぜんぶ落ちる。SmallNumberArea が返す範囲を拡大して読み直せば、元どおりになる。
    /// </summary>
    [Fact]
    public void RereadingTheSmallNumberAreaRecoversDroppedKAndD()
    {
        var screen = FakeScreen.Build(opt: new FakeScreen.Options { DropKdValues = true });

        var first = Parse(screen);
        Assert.True(first.Success, string.Join("\n", first.Errors));
        Assert.Contains(first.Warnings, w => w.Contains("の K を読めませんでした"));
        Assert.Contains(first.Warnings, w => w.Contains("の D を読めませんでした"));

        var area = ResultParser.SmallNumberArea(screen.Words);
        Assert.NotNull(area);
        // K〜A の3列だけを指していて、となりの階級・総与ダメージ量の文字は入らない
        Assert.All(screen.Words.Where(w => area!.Value.Holds(w)), w => Assert.Contains(w.Text, new[] { "K", "D", "A" }.Concat(
            FakeScreen.RealMatch().Select(p => p.A.ToString())).ToArray()));

        var reread = ResultParser.ReplaceArea(screen.Words, area!.Value, FakeScreen.KdaWords());
        var second = ResultParser.Parse(reread, screen, new ParseOptions { SelfName = "Muxwex Oxbramble", CapturedAt = At });

        Assert.True(second.Success, string.Join("\n", second.Errors));
        Assert.Empty(second.Warnings);
        Assert.Equal(FakeScreen.RealMatch().Select(p => (p.Name, p.K, p.D, p.A)),
            second.Match!.Players.Select(p => (p.Name, p.K, p.D, p.A)));
    }

    /// <summary>
    /// 実際に起きた読み違い：日本語で読ませているので、名前とワールドの中の r が「 になり、
    /// そこで語まで切れる（Kura → "Ku" "「" "a"）。切れたままだと自分の行も見つからない。
    /// </summary>
    [Fact]
    public void PutsNamesBackTogetherWhenRIsMisreadAsABracket()
    {
        var r = Parse(FakeScreen.Build(opt: new FakeScreen.Options { MisreadR = true }));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Empty(r.Warnings); // 自分の行も名前で見つかる（ハイライトに頼らない）
        var expected = FakeScreen.RealMatch();
        Assert.Equal(expected.Select(e => (e.Name, e.World)), r.Match!.Players.Select(p => (p.Name, p.World)));
        Assert.True(r.Match.Players.Single(p => p.Self).Name == "Muxwex Oxbramble");
    }

    /// <summary>
    /// FF14 の名前で大文字になるのは先頭と ' - の次だけ、という決まりを手がかりに直す。
    /// 全部大文字の語は読み違い（Ko → KO）、小文字のあとの大文字は空白の読み落とし。
    /// </summary>
    [Fact]
    public void FixesNamesThatWereReadInAllCapitalsOrLostTheirSpace()
    {
        var players = FakeScreen.RealMatch();
        players[0] = players[0] with { Name = "Zorqa PLUMTRAX" };  // Plumtrax → PLUMTRAX
        players[1] = players[1] with { Name = "YqzoVex" };        // Yqzo Vex → YqzoVex
        var r = Parse(FakeScreen.Build(players));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal("Zorqa Plumtrax", r.Match!.Players[0].Name);
        Assert.Equal("Yqzo Vex", r.Match.Players[1].Name);
    }

    /// <summary>
    /// 実際に起きた取り違え：画面の左のチャットが表の行と同じ高さにあると、
    /// 名前の欄に入り込んで、名前が「(3St-valkyrieAi Tiamat Uni Ku」のようになっていた。
    /// </summary>
    [Fact]
    public void IgnoresTheChatNextToTheTable()
    {
        var r = Parse(FakeScreen.Build(opt: new FakeScreen.Options { ChatOnTheLeft = true }));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Empty(r.Warnings);
        Assert.Equal(FakeScreen.RealMatch().Select(e => (e.Name, e.World)),
            r.Match!.Players.Select(p => (p.Name, p.World)));
    }

    /// <summary>
    /// 実際の画面ではアストラが赤・アンブラが青だった。青をアストラと決め打ちしていたため、
    /// 2つの隊が丸ごと入れ替わり、自分の勝敗まで反対に記録されていた。
    /// どちらの配色でも、チーム欄の下地の色に合わせて正しく振り分けられること。
    /// </summary>
    [Theory]
    [InlineData(false)] // アストラが青
    [InlineData(true)]  // アストラが赤
    public void TellsTheTeamsApartWhicheverSideIsRed(bool astraIsRed)
    {
        var r = Parse(FakeScreen.Build(opt: new FakeScreen.Options { AstraIsRed = astraIsRed }));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Empty(r.Warnings);
        Assert.Equal(FakeScreen.RealMatch().Select(e => (e.Name, e.Team)),
            r.Match!.Players.Select(p => (p.Name, p.Team)));
        // 自分はアストラなので、勝ちとして記録される
        Assert.Equal("astra", r.Match.Players.Single(p => p.Self).Team);
        Assert.Equal("win", r.Match.Teams["astra"].Result);
    }

    /// <summary>
    /// l（小文字のエル）は I と読み違えられる（Salim → SaIim）。
    /// 「小文字のあとの大文字は空白の読み落とし」の規則をそのまま当てると、Sa Iim と割れてしまう。
    /// </summary>
    [Fact]
    public void KeepsNamesTogetherWhenLIsMisreadAsCapitalI()
    {
        var r = Parse(FakeScreen.Build(opt: new FakeScreen.Options { MisreadL = true }));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal(FakeScreen.RealMatch().Select(e => e.Name), r.Match!.Players.Select(p => p.Name));
    }

    /// <summary>
    /// 実際に起きた悪循環：K / D / A が読めない行は「数字の列が5つ以上」の条件を満たさず、
    /// 行として数えられない → 拡大して読み直す帯もそこまで届かない → いつまでも読めない。
    /// 10 行そろうこと、読み直しの帯が最後の行まで届くこと。
    /// </summary>
    [Fact]
    public void CountsRowsEvenWhenTheirKdaWasNotRead()
    {
        var screen = FakeScreen.Build(opt: new FakeScreen.Options { DropKdaInLaterRows = true });
        var r = Parse(screen);

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal(10, r.Match!.Players.Count);
        Assert.DoesNotContain(r.Warnings, w => w.Contains("プレイヤーの行が"));

        var area = ResultParser.SmallNumberArea(screen.Words);
        Assert.NotNull(area);
        Assert.True(area!.Value.Bottom >= 202 + 9 * 32, $"読み直しの帯が最後の行まで届いていない（下端 {area.Value.Bottom}）");
    }

    /// <summary>
    /// 表の上の「チーム・○○の勝利！」は大きい字なので、欄の中の小さな WIN / LOSE より確実に読める。
    /// 隊の名前が1文字読み違えられていても通ること（アンブラ → アンフラ）。
    /// </summary>
    [Fact]
    public void ReadsTheWinnerFromTheHeadlineWhenNothingElseCanBeRead()
    {
        var screen = FakeScreen.Build(opt: new FakeScreen.Options
        {
            Headline = "アンフラ", // アンブラの読み違い
            NoWinWord = true,
            NoLoseWord = true,
            AstraKda = "ロ:ロ ロ:ロ ロ:ロ",
            UmbraKda = "ロ:ロ ロ:ロ ロ:ロ",
        });
        var r = Parse(screen);

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal("lose", r.Match!.Teams["astra"].Result);
        Assert.Equal("win", r.Match.Teams["umbra"].Result);
    }

    [Fact]
    public void TeamTotalsComeFromThePlayerRows()
    {
        // 画面の合計欄は読まない。表の数字のほうが確かなので、そちらを足す。
        var players = FakeScreen.RealMatch();
        players[0] = players[0] with { K = 7 };
        var r = Parse(FakeScreen.Build(players));

        Assert.True(r.Success);
        var astra = r.Match!.Players.Where(p => p.Team == "astra").ToList();
        Assert.Equal(astra.Sum(p => p.K), r.Match.Teams["astra"].K);
        Assert.DoesNotContain(r.Warnings, w => w.Contains("合計が合いません"));
    }

    [Fact]
    public void RejectsScreensThatAreNotTheResult()
    {
        var r = ResultParser.Parse(
            new[] { new OcrWord("ファイナルファンタジー", 10, 10, 200, 20), new OcrWord("123", 10, 40, 30, 20) },
            null, new ParseOptions());
        Assert.False(r.Success);
        Assert.Contains(r.Errors, e => e.Contains("見つかりませんでした"));
    }

    [Fact]
    public void FallsBackToHighlightWithAWarningWhenTheSettingsNameIsNotInTheTable()
    {
        var r = Parse(FakeScreen.Build(), selfName: "Zarnobb Elsewhere");
        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal("Muxwex Oxbramble", r.Match!.Players.Single(p => p.Self).Name);
        Assert.Contains(r.Warnings, w => w.Contains("Zarnobb Elsewhere"));
    }

    [Fact]
    public void ReportsWhenSelfIsNotFoundAtAll()
    {
        var screen = FakeScreen.Build();
        // 画素なし（ハイライトで探せない）で、名前も合わない
        var r = ResultParser.Parse(screen.Words, new NoHighlight(screen), new ParseOptions { SelfName = "Zarnobb Elsewhere" });
        Assert.False(r.Success);
        Assert.Contains(r.Errors, e => e.Contains("Zarnobb Elsewhere"));
    }

    /// <summary>名前の色は見えるが、行のハイライトがない画面。</summary>
    private sealed class NoHighlight(FakeScreen inner) : IPixelSource
    {
        public int Width => inner.Width;
        public int Height => inner.Height;
        public (byte R, byte G, byte B) GetPixel(int x, int y)
        {
            var c = inner.GetPixel(x, y);
            return c == (246, 228, 188) ? ((byte)228, (byte)222, (byte)210) : c;
        }
    }

    [Fact]
    public void IdDependsOnContentNotOnCaptureTime()
    {
        var a = Parse(FakeScreen.Build()).Match!;
        var b = ResultParser.Parse(FakeScreen.Build().Words, FakeScreen.Build(), new ParseOptions
        {
            SelfName = "Muxwex Oxbramble",
            CapturedAt = At.AddMinutes(1),
        }).Match!;
        Assert.Equal(a.Id, b.Id);

        var players = FakeScreen.RealMatch();
        players[3] = players[3] with { Dmg = 1 };
        var c = Parse(FakeScreen.Build(players)).Match!;
        Assert.NotEqual(a.Id, c.Id);
    }

    [Fact]
    public void SerializesToTheViewerSchema()
    {
        var json = JsonlStore.Serialize(Parse(FakeScreen.Build(), selfJob: "SGE").Match!);
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        Assert.Equal(1, root.GetProperty("v").GetInt32());
        Assert.Equal("win", root.GetProperty("teams").GetProperty("astra").GetProperty("result").GetString());
        var self = root.GetProperty("players")[2];
        Assert.True(self.GetProperty("self").GetBoolean());
        Assert.Equal("SGE", self.GetProperty("job").GetString());
        Assert.False(root.GetProperty("players")[0].TryGetProperty("self", out _)); // 自分以外には書かない
        Assert.Contains("ダイヤモンド", json); // 日本語はエスケープしない
        Assert.DoesNotContain("\n", json);
    }

    // ---------- 友達の画面で読めなかったもの ----------

    /// <summary>
    /// 実際に起きた読み違い：見出しの「アンブラ」が「ノンフラ」と読まれ（濁点が落ちて、1字違う）、
    /// 1字違いまでしか許していなかったので勝敗が決まらず、試合ごと読めなかった。
    /// </summary>
    [Fact]
    public void ReadsTheWinnerFromTheHeadlineEvenWhenItsDakutenAndALetterAreMisread()
    {
        var r = Parse(FakeScreen.Build(opt: new FakeScreen.Options { Headline = "ノンフラ", NoWinWord = true, NoLoseWord = true }));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal("lose", r.Match!.Teams["astra"].Result);
        Assert.Equal("win", r.Match.Teams["umbra"].Result);
    }

    /// <summary>
    /// 並べ替えに使っている列の見出しは光っていて読めない。1字違いまで許して探していたので、
    /// 「総与ダメージ量」がとなりの「総被ダメージ量」に当たり、K から右の列がひとつずつずれていた。
    /// </summary>
    [Fact]
    public void DoesNotTakeTheNeighbouringHeaderForTheSortedColumn()
    {
        var r = Parse(FakeScreen.Build(opt: new FakeScreen.Options { SortedColumnUnreadable = true }));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Empty(r.Warnings);
        Assert.Equal(FakeScreen.RealMatch().Select(e => (e.K, e.D, e.A, e.Dmg, e.Taken)),
            r.Match!.Players.Select(p => (p.K, p.D, p.A, p.Dmg, p.Taken)));
    }

    /// <summary>
    /// 表の左のパーティ一覧の行が、表の行と行のあいだに並ぶ。表の外の字しかない行まで「表から離れた行」と数えていたので、
    /// 数字が3つしか読めない行（K / D / A と移送時間が落ちた行）のあとで、表が終わったことになっていた（1 行しか読めない）。
    /// </summary>
    [Fact]
    public void KeepsReadingRowsPastThePartyListBetweenThem()
    {
        var r = Parse(FakeScreen.Build(opt: new FakeScreen.Options { PartyListOnTheLeft = true, ThinSecondRow = true }));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal(FakeScreen.RealMatch().Select(e => e.Name), r.Match!.Players.Select(p => p.Name));
    }

    /// <summary>
    /// 「キャラクター名の表示をネームプレート設定に依存させる」で略してあると、姓や名が頭文字だけになる（Frigg V.）。
    /// 1字の語は捨てていたので、頭文字が消え、名前の前に付いたアイコンの読み違い（Ww）も残っていた。
    /// </summary>
    [Fact]
    public void KeepsTheInitialsOfAbbreviatedNames()
    {
        var players = FakeScreen.RealMatch();
        players[0] = players[0] with { Name = "Ww Zorqa P." }; // アイコンの読み違いが前に付く
        players[1] = players[1] with { Name = "Y. Vex" };       // 名のほうを略す
        players[3] = players[3] with { Name = "B. W." };        // 両方を略す
        var r = Parse(FakeScreen.Build(players));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal("Zorqa P.", r.Match!.Players[0].Name);
        Assert.Equal("Y. Vex", r.Match.Players[1].Name);
        Assert.Equal("B. W.", r.Match.Players[3].Name);
    }

    /// <summary>
    /// 表の左に暗いチャット欄が重なっていると、アイコンを探す範囲の中で、そちらがいちばん大きな暗い四角になる。
    /// いちばん大きい四角を採っていたので、チャット欄をアイコンとして読み、全員のジョブが取れなかった。
    /// 名前の前にアイコンの読み違い（Ww）が付いた行が多いと、名前の左端もアイコンの上にずれていた。
    /// </summary>
    [Fact]
    public void FindsTheJobIconNextToTheNameRatherThanTheDarkChatFurtherLeft()
    {
        var screen = FakeScreen.Build(opt: new FakeScreen.Options { IconsAndDarkChatOnTheLeft = true, IconNoiseRows = 6 });
        var r = Parse(screen);

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal(10, r.JobIconAreas.Count);
        Assert.All(r.JobIconAreas, a =>
        {
            Assert.NotNull(a);
            Assert.InRange(a!.Value.X, 420 + FakeScreen.IconX - 1, 420 + FakeScreen.IconX + 1);
        });
        Assert.Equal(FakeScreen.RealMatch().Select(e => e.Name), r.Match!.Players.Select(p => p.Name));
    }

    /// <summary>ワールド名は知っている名前に寄せる（Ifrit が Lfrit と読まれた）。知らない名前はそのまま。</summary>
    [Fact]
    public void SnapsMisreadWorldNamesToKnownWorlds()
    {
        var players = FakeScreen.RealMatch();
        players[0] = players[0] with { World = "Lfrit" };
        players[1] = players[1] with { World = "Zzyzxland" };
        var r = Parse(FakeScreen.Build(players));

        Assert.True(r.Success, string.Join("\n", r.Errors));
        Assert.Equal("Ifrit", r.Match!.Players[0].World);
        Assert.Equal("Zzyzxland", r.Match.Players[1].World);
    }

    /// <summary>「シルバー」が「シ丿レヾー」と読まれる（ル が2字に割れ、バ が ヾ になる）。</summary>
    [Theory]
    [InlineData("シ丿レヾー")]
    [InlineData("シ)レバー")]
    public void ReadsSilverEvenWhenItsLetterIsSplitInTwo(string misread)
    {
        Assert.Equal("シルバー", ResultParser.MatchTier(misread));
    }
}

public class MapRotationTests
{
    /// <summary>
    /// マップは 1 時間ごとに 7 つを順に回る。
    /// 実際の画面で確認した並び（2026-09-23 10:00 日本時間が「ハルモニア戦争図書館」）を、
    /// 前後 24 時間ぶんそのまま突き合わせる。
    /// </summary>
    [Fact]
    public void FollowsTheHourlyRotation()
    {
        var jst = TimeSpan.FromHours(9);
        var expected = new[]
        {
            (9, "東方絡繰御殿"), (10, "ハルモニア戦争図書館"), (11, "レッド・サンズ"), (12, "パライストラ"),
            (13, "ヴォルカニック・ハート"), (14, "ベイサイド・バトルグラウンド"), (15, "クラウドナイン"),
            (16, "東方絡繰御殿"), (17, "ハルモニア戦争図書館"), (18, "レッド・サンズ"), (19, "パライストラ"),
            (20, "ヴォルカニック・ハート"), (21, "ベイサイド・バトルグラウンド"), (22, "クラウドナイン"),
            (23, "東方絡繰御殿"),
        };
        foreach (var (hour, map) in expected)
        {
            var at = new DateTimeOffset(2026, 9, 23, hour, 30, 0, jst);
            Assert.Equal(map, GameData.MapAt(at));
        }

        // 日付をまたいだ先も続く
        Assert.Equal("ハルモニア戦争図書館", GameData.MapAt(new DateTimeOffset(2026, 9, 24, 0, 30, 0, jst)));
        Assert.Equal("レッド・サンズ", GameData.MapAt(new DateTimeOffset(2026, 9, 24, 8, 30, 0, jst)));

        // 時差のある場所でも、同じ瞬間なら同じマップ
        Assert.Equal(GameData.MapAt(new DateTimeOffset(2026, 9, 23, 10, 30, 0, jst)),
            GameData.MapAt(new DateTimeOffset(2026, 9, 23, 1, 30, 0, TimeSpan.Zero)));
    }

    [Fact]
    public void TellsHowFarIntoTheMapItIs()
    {
        var jst = TimeSpan.FromHours(9);
        Assert.Equal(0, GameData.MinutesIntoMap(new DateTimeOffset(2026, 9, 23, 10, 0, 0, jst)), 3);
        Assert.Equal(46, GameData.MinutesIntoMap(new DateTimeOffset(2026, 9, 23, 10, 46, 0, jst)), 3);
    }
}

public class JsonlStoreTests
{
    [Fact]
    public void AppendsToDailyFilesAndSkipsKnownIds()
    {
        var dir = Path.Combine(Path.GetTempPath(), "unicr-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var store = new JsonlStore(dir);
            var day1 = new DateTimeOffset(2026, 9, 22, 23, 50, 0, TimeSpan.FromHours(9));
            var day2 = day1.AddMinutes(20); // 日付が変わる

            var m1 = new MatchRecord { Id = "aaa" };
            var m2 = new MatchRecord { Id = "bbb" };
            Assert.True(store.Append(m1, day1));
            Assert.False(store.Append(m1, day1)); // 同じ id は書かない
            Assert.True(store.Append(m2, day2));

            Assert.Single(File.ReadAllLines(store.PathFor(day1)));
            Assert.Single(File.ReadAllLines(store.PathFor(day2)));
            Assert.EndsWith("matches-2026-09-22.jsonl", store.PathFor(day1));
            Assert.EndsWith("matches-2026-09-23.jsonl", store.PathFor(day2));
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }
}
