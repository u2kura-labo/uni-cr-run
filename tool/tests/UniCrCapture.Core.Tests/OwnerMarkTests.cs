using UniCrCapture.Core;
using Xunit;

namespace UniCrCapture.Core.Tests;

public class OwnerMarkTests
{
    [Fact]
    public void EncodesTheSelfCharacterAsBase64()
    {
        var screen = FakeScreen.Build();
        var match = ResultParser.Parse(screen.Words, screen, new ParseOptions { SelfName = "Muxwex Oxbramble" }).Match!;
        match.Owner = OwnerMark.For(match);

        Assert.Equal("b3duZXI9TXV4d2V4IE94YnJhbWJsZUBUaWFtYXQ=", match.Owner); // "owner=Muxwex Oxbramble@Tiamat"
        Assert.Equal("Muxwex Oxbramble@Tiamat", OwnerMark.Read(match.Owner));
        Assert.DoesNotContain("Muxwex", match.Owner);
        Assert.Contains("\"o\":\"b3duZXI9", JsonlStore.Serialize(match));
    }
}
