// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import ConnectPanel from "./ConnectPanel";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("./api", () => ({ signIn: vi.fn() }));
const signIn = vi.mocked(api.signIn);

const PROPS = { appName: "Claude", appHost: "claude.ai", signedIn: true, pipelines: ["Traxo", "Zero One"], allowed: true, google: true, binding: "b1" };
const assign = vi.fn();
const fetchMock = vi.fn();
const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  refresh.mockReset();
  signIn.mockReset();
  assign.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("location", { assign });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });

describe("ConnectPanel", () => {
  it("shows the app name, host and pipeline labels", () => {
    render(<ConnectPanel {...PROPS} />);
    expect(screen.getByRole("heading", { name: "Connect Claude to Monsoon?" })).toBeInTheDocument();
    expect(screen.getByText("Claude will be able to read your contacts, notes and to-dos in:")).toBeInTheDocument();
    expect(screen.getByText("Traxo · Zero One")).toBeInTheDocument();
    expect(screen.getByText("It cannot change anything.")).toBeInTheDocument();
    expect(screen.getByText("What it reads is sent to Claude.")).toBeInTheDocument();
    expect(screen.getByText("claude.ai")).toBeInTheDocument();
    expect(button("Connect")).toBeEnabled();
    expect(button("Cancel")).toBeEnabled();
  });

  it("shows the app's name as plain text", () => {
    render(<ConnectPanel {...PROPS} appName="<b>x</b>" />);
    expect(screen.getByRole("heading", { name: "Connect <b>x</b> to Monsoon?" })).toBeInTheDocument();
  });

  it("shows no Connect button when not allowed", () => {
    render(<ConnectPanel {...PROPS} allowed={false} />);
    expect(screen.getByText("The connector is not switched on for your account yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("It cannot change anything.")).toBeNull();
  });

  it("Connect posts allow with the browser's time zone and goes where the server says", async () => {
    fetchMock.mockResolvedValue(reply(200, { redirect: "https://claude.ai/cb?code=1" }));
    render(<ConnectPanel {...PROPS} />);
    await userEvent.click(button("Connect"));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://claude.ai/cb?code=1"));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/monsoon/connector/approve");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ decision: "allow", binding: "b1", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    // Leaving the page: no second press.
    expect(button("Connect")).toBeDisabled();
  });

  it("Cancel posts deny", async () => {
    fetchMock.mockResolvedValue(reply(200, { redirect: "https://claude.ai/cb?error=access_denied" }));
    render(<ConnectPanel {...PROPS} />);
    await userEvent.click(button("Cancel"));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://claude.ai/cb?error=access_denied"));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ decision: "deny", binding: "b1" });
  });

  it("asks the server again when the approval is refused", async () => {
    fetchMock.mockResolvedValue(reply(400, { error: "invalid_request" }));
    render(<ConnectPanel {...PROPS} />);
    await userEvent.click(button("Connect"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(assign).not.toHaveBeenCalled();
    expect(button("Connect")).toBeEnabled();
  });

  it("lets the person try again after a network failure", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    render(<ConnectPanel {...PROPS} />);
    await userEvent.click(button("Connect"));
    await waitFor(() => expect(button("Connect")).toBeEnabled());
    expect(assign).not.toHaveBeenCalled();
  });

  it("signed out: signs in with a company code and passcode, then reads the page again", async () => {
    signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    render(<ConnectPanel {...PROPS} signedIn={false} allowed={false} pipelines={[]} />);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in with Google" })).toHaveAttribute("href", "/api/monsoon/google/start?connect=1");
    await userEvent.type(screen.getByLabelText("Company code"), " Acme-Co ");
    await userEvent.type(screen.getByLabelText("Passcode"), "secret");
    await userEvent.click(button("Unlock"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(signIn).toHaveBeenCalledWith("acme-co", "secret");
  });

  it("signed out: shows why a sign-in was refused", async () => {
    signIn.mockResolvedValue({ status: 401, body: { error: "Wrong company code or passcode." } });
    render(<ConnectPanel {...PROPS} signedIn={false} google={false} />);
    expect(screen.queryByRole("link")).toBeNull();
    await userEvent.type(screen.getByLabelText("Company code"), "acme-co");
    await userEvent.type(screen.getByLabelText("Passcode"), "nope");
    await userEvent.click(button("Unlock"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong company code or passcode.");
    expect(refresh).not.toHaveBeenCalled();
  });
});
