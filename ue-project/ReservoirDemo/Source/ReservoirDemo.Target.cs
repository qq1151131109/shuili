using UnrealBuildTool;
using System.Collections.Generic;

public class ReservoirDemoTarget : TargetRules
{
	public ReservoirDemoTarget(TargetInfo Target) : base(Target)
	{
		BuildEnvironment = TargetBuildEnvironment.Unique;
		DefaultBuildSettings = BuildSettingsVersion.V6;
		IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
		Type = TargetType.Game;
		ExtraModuleNames.Add("ReservoirDemo");
	}
}
