import type { Metadata } from "next";
import LegalPage, { LEGAL_EMAIL } from "@/components/legal/LegalPage";

export const metadata: Metadata = {
  title: "Privacy Policy | Monsoon",
  description: "How Carlisle Systems Inc. handles personal information in Monsoon.",
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy">
      <p>
        This policy explains how Carlisle Systems Inc., a Wyoming corporation (“we”, “us”), handles personal information in
        connection with the Monsoon application and the websites on which it is offered (the “Services”). If you have a signed
        agreement with us, that agreement prevails where it differs from this policy, except in the section “Google user data”.
      </p>

      <h2>1. Information we handle</h2>
      <ul>
        <li>Account information, such as your name, email address, sign-in identifiers and requests for access.</li>
        <li>Content that you or your users submit, such as contact records, notes, images, dictation and messages.</li>
        <li>Information from accounts and services that you choose to connect, as those connections allow.</li>
        <li>Technical and usage information, such as log records, sign-in attempts and which features are used.</li>
      </ul>

      <h2>2. How we use it</h2>
      <p>
        We use this information to provide, maintain, secure, support and improve the Services, to communicate with you, and to
        comply with law. Some features use artificial intelligence to process content in order to produce the result you ask for.
      </p>

      <h2>3. Google user data</h2>
      <p>
        If you sign in with Google or connect a Google account, we receive only the information covered by the permissions you
        approve on Google’s own screen. Depending on what you connect, this may include:
      </p>
      <ul>
        <li>your name, email address and Google account identifier, used to sign you in and to identify the connected account;</li>
        <li>
          Google Drive files that you choose or that are created through Monsoon, and their details, used to keep a Monsoon folder
          in your Drive and to add files to drafts you approve; and
        </li>
        <li>Gmail messages, used to show and record correspondence with your contacts and to prepare drafts in your mailbox.</li>
      </ul>
      <p>
        We store the authorization needed to keep the connection working, and the records that these features create in your
        Monsoon account. We share Google user data only with service providers that process it for us to provide these
        features, including artificial intelligence providers, or as needed for security or to comply with law.
      </p>
      <p>
        Monsoon’s use and transfer of information received from Google APIs to any other app will adhere to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>,
        including the Limited Use requirements. We do not sell Google user data, use it for advertising, or use it to train
        generalized artificial intelligence models.
      </p>
      <p>
        You can end a connection at any time in your{" "}
        <a href="https://myaccount.google.com/connections">Google Account settings</a>. Ending it stops further access. It does
        not remove records already saved in Monsoon; to request that, see section 6.
      </p>

      <h2>4. When we share information</h2>
      <p>
        We do not sell personal information. We may share information with personnel, contractors and service providers who help
        us operate the Services, such as hosting and artificial intelligence providers; where we believe in good faith that the
        law, legal process or a governmental request requires it; with a successor to or acquirer of the relevant business; and
        with your consent. For Google user data, section 3 applies.
      </p>

      <h2>5. Storage and security</h2>
      <p>
        Information may be processed in countries other than your own. We use commercially reasonable measures designed to
        protect it. No system is completely secure, and we do not guarantee the security of any information. We keep information
        for as long as reasonably needed for the purposes in this policy or as required by law.
      </p>

      <h2>6. Your requests</h2>
      <p>
        Depending on where you live, you may have rights to access, correct, delete or receive a copy of your personal
        information. To make a request, write to us at the address below. We may need to confirm your identity, and we may keep
        copies in backups until they are overwritten in the ordinary course and as required by law.
      </p>

      <h2>7. People whose details are in a customer’s records</h2>
      <p>
        Our customers decide which contact information they put into Monsoon, and we process it on their behalf. If your details
        are in a customer’s records, please contact that customer. We may pass requests we receive on to the customer.
      </p>

      <h2>8. Cookies and device storage</h2>
      <p>
        The Services use cookies and storage on your device to keep you signed in, remember your choices and hold work in
        progress.
      </p>

      <h2>9. Children</h2>
      <p>The Services are for business use and are not directed to anyone under 18.</p>

      <h2>10. Changes and contact</h2>
      <p>
        We may update this policy by posting a new version on this page. Questions and requests: Carlisle Systems Inc.,{" "}
        <a href={`mailto:${LEGAL_EMAIL}`}>{LEGAL_EMAIL}</a>.
      </p>
    </LegalPage>
  );
}
