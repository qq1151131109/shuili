#include "OrbitPawn.h"
#include "Camera/CameraComponent.h"
#include "GameFramework/SpringArmComponent.h"
#include "Components/InputComponent.h"

AOrbitPawn::AOrbitPawn()
{
	PrimaryActorTick.bCanEverTick = false;

	USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
	SetRootComponent(Root);

	SpringArm = CreateDefaultSubobject<USpringArmComponent>(TEXT("SpringArm"));
	SpringArm->SetupAttachment(Root);
	SpringArm->TargetArmLength = DefaultArmLength;
	SpringArm->bDoCollisionTest = false;
	SpringArm->bUsePawnControlRotation = false;
	SpringArm->bEnableCameraLag = false;
	// 与 Blender 机位一致: 俯角 21°, 从上游左岸看向坝体
	SpringArm->SetRelativeRotation(FRotator(-21.f, -54.f, 0.f));

	Camera = CreateDefaultSubobject<UCameraComponent>(TEXT("Camera"));
	Camera->SetupAttachment(SpringArm, USpringArmComponent::SocketName);
	Camera->bUsePawnControlRotation = false;
	Camera->SetFieldOfView(60.f);

	AutoPossessPlayer = EAutoReceiveInput::Player0;
}

void AOrbitPawn::SetupPlayerInputComponent(UInputComponent* PlayerInputComponent)
{
	Super::SetupPlayerInputComponent(PlayerInputComponent);

	PlayerInputComponent->BindAction("OrbitDrag", IE_Pressed, this, &AOrbitPawn::BeginDrag);
	PlayerInputComponent->BindAction("OrbitDrag", IE_Released, this, &AOrbitPawn::EndDrag);

	PlayerInputComponent->BindAxis("OrbitYaw", this, &AOrbitPawn::YawInput);
	PlayerInputComponent->BindAxis("OrbitPitch", this, &AOrbitPawn::PitchInput);
	PlayerInputComponent->BindAxis("Zoom", this, &AOrbitPawn::ZoomInput);
}

void AOrbitPawn::BeginDrag()
{
	bDragging = true;
}

void AOrbitPawn::EndDrag()
{
	bDragging = false;
}

void AOrbitPawn::YawInput(float Value)
{
	if (!bDragging || FMath::IsNearlyZero(Value))
	{
		return;
	}
	FRotator R = SpringArm->GetRelativeRotation();
	R.Yaw += Value * RotateSpeed;
	SpringArm->SetRelativeRotation(R);
}

void AOrbitPawn::PitchInput(float Value)
{
	if (!bDragging || FMath::IsNearlyZero(Value))
	{
		return;
	}
	FRotator R = SpringArm->GetRelativeRotation();
	R.Pitch = FMath::Clamp(R.Pitch - Value * RotateSpeed, -80.f, -5.f);
	SpringArm->SetRelativeRotation(R);
}

void AOrbitPawn::ZoomInput(float Value)
{
	if (FMath::IsNearlyZero(Value))
	{
		return;
	}
	SpringArm->TargetArmLength = FMath::Clamp(
		SpringArm->TargetArmLength - Value * ZoomSpeed,
		MinArmLength,
		MaxArmLength);
}
