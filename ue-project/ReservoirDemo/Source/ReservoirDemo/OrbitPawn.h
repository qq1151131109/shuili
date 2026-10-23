#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Pawn.h"
#include "OrbitPawn.generated.h"

class USpringArmComponent;
class UCameraComponent;

/**
 * 演示用环绕相机: 左键拖动旋转, 滚轮缩放.
 * 根节点即环绕中心, 弹簧臂长度即观察距离.
 */
UCLASS()
class RESERVOIRDEMO_API AOrbitPawn : public APawn
{
	GENERATED_BODY()

public:
	AOrbitPawn();

	virtual void SetupPlayerInputComponent(class UInputComponent* PlayerInputComponent) override;

	UPROPERTY(EditAnywhere, Category = "Orbit")
	float RotateSpeed = 0.35f;

	UPROPERTY(EditAnywhere, Category = "Orbit")
	float ZoomSpeed = 3000.f;

	UPROPERTY(EditAnywhere, Category = "Orbit")
	float MinArmLength = 6000.f;

	UPROPERTY(EditAnywhere, Category = "Orbit")
	float MaxArmLength = 160000.f;

	UPROPERTY(EditAnywhere, Category = "Orbit")
	float DefaultArmLength = 80000.f;

protected:
	void BeginDrag();
	void EndDrag();
	void YawInput(float Value);
	void PitchInput(float Value);
	void ZoomInput(float Value);

	UPROPERTY(VisibleAnywhere)
	USpringArmComponent* SpringArm;

	UPROPERTY(VisibleAnywhere)
	UCameraComponent* Camera;

	bool bDragging = false;
};
