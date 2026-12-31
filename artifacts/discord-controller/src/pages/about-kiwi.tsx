import { useEffect, useState } from "react";
import { ArrowLeft, Moon, Wifi } from "lucide-react";
import { useLocation } from "wouter";

function getManilaTime() {
  const parts = new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts();
  const hour = parts.find((part) => part.type === "hour")?.value;
  const minute = parts.find((part) => part.type === "minute")?.value;
  return `${hour}:${minute}`;
}

const aboutItems = [
  {
    label: "Application version",
    value: "Kiwi Browser 137.0.7337.0",
  },
  {
    label: "Operating system",
    value: "Android 17; 25078RA3EA Build/CP2A.260605.016",
  },
  {
    label: "Display region",
    value: "Philippines (Asia/Manila)",
  },
  {
    label: "Legal information",
    value: "Copyright 2026 Geometry OU. All rights reserved.",
  },
];

export default function AboutKiwi() {
  const [, setLocation] = useLocation();
  const [time, setTime] = useState(getManilaTime);

  useEffect(() => {
    const timer = window.setInterval(() => setTime(getManilaTime()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <main
      className="min-h-dvh bg-[#191d1f] text-[#e2e3e5]"
      style={{ fontFamily: '"Roboto", Arial, sans-serif' }}
    >
      <div className="flex h-20 items-center justify-between px-6 text-[14px] font-medium sm:px-8">
        <span aria-label="Current time in the Philippines">{time}</span>
        <div className="flex items-center gap-2 text-[#c2c6c9]" aria-hidden="true">
          <span className="text-[11px] leading-3">11.5<br />KB/s</span>
          <Moon className="h-5 w-5 fill-current" />
          <span className="text-[12px] tracking-[2px]">▪▪▪▪</span>
          <Wifi className="h-5 w-5" />
          <span className="rounded-md bg-[#1688ef] px-1.5 text-[13px] leading-5 text-white">56</span>
        </div>
      </div>

      <header className="flex h-16 items-center gap-8 px-6 sm:px-8">
        <button
          type="button"
          onClick={() => setLocation("/login")}
          className="-ml-1 inline-flex h-10 w-10 items-center justify-center rounded-full text-[#d9dbde] hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#aeb4b8]"
          aria-label="Back to dashboard"
        >
          <ArrowLeft className="h-7 w-7" strokeWidth={2} />
        </button>
        <h1 className="text-[30px] font-normal tracking-[-0.5px]">About Kiwi Browser</h1>
      </header>

      <section aria-label="About Kiwi Browser" className="mt-5">
        {aboutItems.map(({ label, value }, index) => (
          <div
            key={label}
            className={`flex min-h-[111px] flex-col justify-center gap-0.5 px-[26px] ${
              index < aboutItems.length - 1 ? "border-b border-[#44494c]" : ""
            }`}
          >
            <h2 className="text-[21px] font-normal leading-7">{label}</h2>
            <p className="text-[19px] leading-7 text-[#b9bdc1]">{value}</p>
          </div>
        ))}
      </section>

      <div className="fixed inset-x-0 bottom-0 flex h-8 items-center justify-center border-t border-[#383d40] bg-[#191d1f]">
        <span className="h-1.5 w-[134px] rounded-full bg-[#898c8f]" aria-hidden="true" />
      </div>
    </main>
  );
}
