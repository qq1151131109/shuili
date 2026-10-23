using UnrealBuildTool;
using System.Collections.Generic;

public class ReservoirDemoEditorTarget : TargetRules
{
	public ReservoirDemoEditorTarget(TargetInfo Target) : base(Target)
	{
		BuildEnvironment = TargetBuildEnvironment.Unique;
		DefaultBuildSettings = BuildSettingsVersion.V6;
		IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
		Type = TargetType.Editor;
		ExtraModuleNames.Add("ReservoirDemo");
	}
}
