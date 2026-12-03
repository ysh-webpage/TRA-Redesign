import activity from "react-useanimations/lib/activity";
import alertCircle from "react-useanimations/lib/alertCircle";
import alertOctagon from "react-useanimations/lib/alertOctagon";
import alertTriangle from "react-useanimations/lib/alertTriangle";
import arrowDown from "react-useanimations/lib/arrowDown";
import arrowUp from "react-useanimations/lib/arrowUp";
import award from "react-useanimations/lib/award";
import bookmark from "react-useanimations/lib/bookmark";
import box from "react-useanimations/lib/box";
import calendar from "react-useanimations/lib/calendar";
import checkBox from "react-useanimations/lib/checkBox";
import checkCircle from "react-useanimations/lib/checkCircle";
import chevronDown from "react-useanimations/lib/chevronDown";
import chevronLeft from "react-useanimations/lib/chevronLeft";
import chevronRight from "react-useanimations/lib/chevronRight";
import chevronUp from "react-useanimations/lib/chevronUp";
import chevronsLeft from "react-useanimations/lib/chevronsLeft";
import chevronsRight from "react-useanimations/lib/chevronsRight";
import circle from "react-useanimations/lib/circle";
import clipboard from "react-useanimations/lib/clipboard";
import clock from "react-useanimations/lib/clock";
import code from "react-useanimations/lib/code";
import copy from "react-useanimations/lib/copy";
import download from "react-useanimations/lib/download";
import downloadCloud from "react-useanimations/lib/downloadCloud";
import edit from "react-useanimations/lib/edit";
import error from "react-useanimations/lib/error";
import explore from "react-useanimations/lib/explore";
import fileText from "react-useanimations/lib/fileText";
import flag from "react-useanimations/lib/flag";
import grid from "react-useanimations/lib/grid";
import help from "react-useanimations/lib/help";
import info from "react-useanimations/lib/info";
import key from "react-useanimations/lib/key";
import layout from "react-useanimations/lib/layout";
import loading from "react-useanimations/lib/loading";
import lock from "react-useanimations/lib/lock";
import logIn from "react-useanimations/lib/logIn";
import logOut from "react-useanimations/lib/logOut";
import map from "react-useanimations/lib/map";
import mapPin from "react-useanimations/lib/mapPin";
import menu from "react-useanimations/lib/menu";
import minus from "react-useanimations/lib/minus";
import minusCircle from "react-useanimations/lib/minusCircle";
import minusSquare from "react-useanimations/lib/minusSquare";
import monitor from "react-useanimations/lib/monitor";
import moon from "react-useanimations/lib/moon";
import moreVertical from "react-useanimations/lib/moreVertical";
import navigation2 from "react-useanimations/lib/navigation2";
import notification from "react-useanimations/lib/notification";
import notification3 from "react-useanimations/lib/notification3";
import percent from "react-useanimations/lib/percent";
import playPause from "react-useanimations/lib/playPause";
import plusCircle from "react-useanimations/lib/plusCircle";
import plusSquare from "react-useanimations/lib/plusSquare";
import radio from "react-useanimations/lib/radio";
import radioButton from "react-useanimations/lib/radioButton";
import refresh from "react-useanimations/lib/refresh";
import repeat from "react-useanimations/lib/repeat";
import save from "react-useanimations/lib/save";
import searchToX from "react-useanimations/lib/searchToX";
import send from "react-useanimations/lib/send";
import server from "react-useanimations/lib/server";
import settings from "react-useanimations/lib/settings";
import settings2 from "react-useanimations/lib/settings2";
import share from "react-useanimations/lib/share";
import shield from "react-useanimations/lib/shield";
import smartphone from "react-useanimations/lib/smartphone";
import square from "react-useanimations/lib/square";
import sun from "react-useanimations/lib/sun";
import sunrise from "react-useanimations/lib/sunrise";
import tag from "react-useanimations/lib/tag";
import trash2 from "react-useanimations/lib/trash2";
import uploadCloud from "react-useanimations/lib/uploadCloud";
import user from "react-useanimations/lib/user";
import userPlus from "react-useanimations/lib/userPlus";
import users from "react-useanimations/lib/users";
import visibility from "react-useanimations/lib/visibility";
import wifiOff from "react-useanimations/lib/wifiOff";
import wind from "react-useanimations/lib/wind";
import xOctagon from "react-useanimations/lib/xOctagon";
import zap from "react-useanimations/lib/zap";

export interface UseAnimationAsset {
  animationData: Record<string, unknown>;
  interaction?: string;
}

export const USE_ANIMATIONS_MAP = {
  activity,
  alertCircle,
  alertOctagon,
  alertTriangle,
  arrowDown,
  arrowUp,
  award,
  bookmark,
  box,
  calendar,
  checkBox,
  checkCircle,
  chevronDown,
  chevronLeft,
  chevronRight,
  chevronUp,
  chevronsLeft,
  chevronsRight,
  circle,
  clipboard,
  clock,
  code,
  copy,
  download,
  downloadCloud,
  edit,
  error,
  explore,
  fileText,
  flag,
  grid,
  help,
  info,
  key,
  layout,
  loading,
  lock,
  logIn,
  logOut,
  map,
  mapPin,
  menu,
  minus,
  minusCircle,
  minusSquare,
  monitor,
  moon,
  moreVertical,
  navigation2,
  notification,
  notification3,
  percent,
  playPause,
  plusCircle,
  plusSquare,
  radio,
  radioButton,
  refresh,
  repeat,
  save,
  searchToX,
  send,
  server,
  settings,
  settings2,
  share,
  shield,
  smartphone,
  square,
  sun,
  sunrise,
  tag,
  trash2,
  uploadCloud,
  user,
  userPlus,
  users,
  visibility,
  wifiOff,
  wind,
  xOctagon,
  zap,
} as unknown as Record<string, UseAnimationAsset>;

export const USE_ANIMATIONS_KEYS = Object.keys(USE_ANIMATIONS_MAP);

/** Resolve a `ua:<key>` or `<key>@end` icon identifier to its Lottie asset. */
export function resolveUseAnimation(iconName: unknown): {
  key: string;
  asset: UseAnimationAsset | null;
  startAtEnd: boolean;
} {
  const raw = String(iconName ?? "").trim();
  const withoutPrefix = raw.startsWith("ua:") ? raw.slice(3) : raw;
  const startAtEnd = withoutPrefix.endsWith("@end");
  const key = startAtEnd ? withoutPrefix.slice(0, -4) : withoutPrefix;
  return {
    key,
    asset: USE_ANIMATIONS_MAP[key] ?? null,
    startAtEnd,
  };
}
