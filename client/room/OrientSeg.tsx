// 横/竖切换：点另一个轴切换横竖；再点当前轴则反向（从右到左 / 从下到上）
import { axisOf, isReversed, type Axis, type Orientation } from "../../shared/rules";
import { Icon, type IconName } from "../ui/Icon";

export const ORIENT_LABEL: Record<Orientation, string> = {
  h: "横排",
  hr: "横排·从右到左",
  v: "竖排",
  vr: "竖排·从下到上",
};

export function OrientSeg(props: { o: Orientation; onPick: (axis: Axis) => void; dark?: boolean }) {
  const axis = axisOf(props.o);
  const rev = isReversed(props.o);
  const btn = (a: Axis, label: string, arrow: IconName) => (
    <button
      type="button"
      class={axis === a ? "on" : ""}
      aria-label={axis === a ? `${ORIENT_LABEL[props.o]}，再点一次反向` : label}
      // 不抢输入框焦点，避免键盘收起
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => props.onPick(a)}
    >
      {label}
      <i class={`dir ${axis === a ? "show" : ""} ${axis === a && rev ? "rev" : ""}`} aria-hidden="true">
        <Icon name={arrow} size="xs" />
      </i>
    </button>
  );
  return (
    <div class={`seg orient-seg ${props.dark ? "dark" : ""}`} role="group" aria-label="排列方向">
      <span class={`seg-thumb ${axis}`} />
      {btn("h", "横", "arrowRight")}
      {btn("v", "竖", "arrowDown")}
    </div>
  );
}
