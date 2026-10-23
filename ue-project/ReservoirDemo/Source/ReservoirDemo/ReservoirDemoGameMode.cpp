#include "ReservoirDemoGameMode.h"
#include "OrbitPawn.h"

AReservoirDemoGameMode::AReservoirDemoGameMode()
{
	DefaultPawnClass = AOrbitPawn::StaticClass();
	bStartPlayersAsSpectators = false;
}
