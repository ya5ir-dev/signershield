# Bybit-style attack replay: (A) unprotected Safe gets drained, (B) SignerShield blocks + vetoes it.
$env:PATH = "$env:USERPROFILE\.foundry\bin;$env:PATH"
Push-Location "$PSScriptRoot\..\contracts"
forge test --match-contract BybitReplay -vv
Pop-Location
