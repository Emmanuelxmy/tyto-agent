// Made-up emails written the way people write them, each with the line a
// helpful person would mention first. `key: null` means nothing in it needs
// the reader. Used to measure src/gmail/digest.ts, not to describe it.

export interface KeyLine {
  from?: string;
  body: string;
  key: string | null; // part of the right sentence
}

// Used while improving the patterns.
export const TUNING: KeyLine[] = [
  { body: "Hi, hope you had a good weekend. I was wondering if you'd be free to look over my essay. It's about four pages. No rush at all.", key: 'look over my essay' },
  { body: "Great seeing you Saturday. Don't forget to bring your insurance card to the appointment. Parking is behind the building.", key: 'insurance card' },
  { body: 'Hey! Any chance of a lift to the airport on Sunday. My flight is at noon. I can pay for gas.', key: 'lift to the airport' },
  { body: 'The plumber came by this morning. He says the part is on order. You will need to be home Tue between 9 and 12 to let him in.', key: 'need to be home' },
  { body: 'Hello all, minutes are attached. Comments back to me by Fri would be appreciated. Thanks for a good meeting.', key: 'Comments back' },
  { body: "Your books are ready for pickup. They'll be held at the front desk until Jan 5. After that they go back on the shelf.", key: 'until Jan 5' },
  { body: "Morning. Choir is off this week because the hall is flooded. We're back as normal the week after. Keep practising!", key: 'Choir is off' },
  { body: "Hi love, the weather here is awful. Dad's hip is much better. We're all thinking of you.", key: null },
  { body: 'Thanks so much for the flowers. They are beautiful and they made my day. Talk soon.', key: null },
  { from: 'Dr Patel <info@elmclinic.example>', body: 'Your results are back and everything looks normal. Dr Patel would like you to book a follow-up in March. Call the desk any weekday morning.', key: 'book a follow-up' },
  { from: 'Rosa <hello@rosasbakery.example>', body: 'Hi, this is Rosa from the bakery. We only have lemon left for Saturday. Is lemon all right, or should I cancel the order? Thanks, Rosa.', key: 'Is lemon all right' },
  { body: "Just checking in on the invoice from last month. It's still showing as unpaid on our side. Could you take a look when you get a moment?", key: 'take a look' },
  { body: "It was lovely to hear your voice. I'd really appreciate it if you could send me that soup recipe. Everyone keeps asking about it.", key: 'soup recipe' },
  { body: 'Update on the trip: the hotel moved our booking. We now check in on Dec 12 instead of Dec 11. Flights are unchanged.', key: 'Dec 12 instead' },
  { from: 'Shop <offers@shop.example>', body: 'Ready to save? Everything is half price until Friday. Have you seen our new boots? Shop now.', key: null },
  { body: 'The committee met last night. They approved the ramp. They need a letter from you saying you support it. Two lines is plenty.', key: 'need a letter from you' },
];

// Also seen while improving them, so a good score here proves little.
export const SEEN: KeyLine[] = [
  { body: "Hope the new place is treating you well. Would you mind if I borrowed the folding table for the weekend. I'd have it back Monday.", key: 'folding table' },
  { body: "Hi there. The recital has been pushed to the 14th. Same hall, same time. The kids are thrilled to have another week.", key: 'pushed to the 14th' },
  { body: 'Reminder from the front office. Make sure your locker is emptied before Dec 18. Anything left will be donated.', key: 'locker is emptied' },
  { body: "Quick one. I still haven't got your T-shirt size. The order goes in tonight. Otherwise I'll guess!", key: 'T-shirt size' },
  { body: 'We had such a good time at the lake. The dog slept the whole way home. Photos to follow.', key: null },
  { body: "Good news, the job is yours if you want it. Have a think and tell me either way by Thurs. The start date would be in February.", key: 'tell me either way' },
  { from: 'Northside Library <info@northside.example>', body: 'Hello, this is Priya at the library. The talking book you asked for has arrived. Do you want it posted, or will you collect it? We open at ten.', key: 'Do you want it posted' },
  { body: "Sorry for the slow reply. I talked to Ben and he's happy with the plan. Nothing needed from you. I'll report back next week.", key: null },
  { body: "I'm at the pharmacy. They won't release the prescription without your date of birth. Ring me as soon as you get this.", key: 'Ring me' },
  { body: 'Hi everyone, book club is at my house this time. It would be great if someone could bring chairs. We start at 7.', key: 'bring chairs' },
  { body: 'Hello. Your table for four is confirmed. Kindly confirm any allergies at least a day ahead. We look forward to seeing you.', key: 'confirm any allergies' },
  { from: 'Daily Digest <newsletter@digest.example>', body: 'What will the markets do next? Our editors weigh in. Could you be missing out? Read more inside.', key: null },
  { body: 'Happy birthday! I hope the day is full of cake. I will raise a glass to you tonight.', key: null },
  { body: "I've put the spare key under the blue pot. The alarm code is the same. Remember to feed the cat twice a day. She likes the gravy ones.", key: 'feed the cat' },
  { body: "The bus isn't running tomorrow because of the strike. I can drive you if that helps. I leave at eight.", key: "isn't running tomorrow" },
  { body: 'Thanks for the draft. I like the opening a lot. The second page needs a source for the hiring figures. Then I think it is done.', key: 'needs a source' },
];

// First scored 8 of 16, then used to improve the patterns.
export const SECOND: KeyLine[] = [
  { body: "Hi Gran, school was fun this week. We made a volcano. Are you coming to my play? Love, Theo.", key: 'coming to my play' },
  { body: 'Good afternoon. Your prescription has run out of refills. Contact the surgery to arrange a review. Regards, the practice team.', key: 'arrange a review' },
  { body: "Long day here. The car failed its inspection and it's going to be six hundred. Can't see how we cover it this month. Thoughts?", key: 'Thoughts?' },
  { body: 'We looked at your application. One document is missing, the proof of address. Upload it or post it to us. We cannot go further without it.', key: 'One document is missing' },
  { body: "You must be exhausted after the move! We need a proper catch-up one of these days. Give the cats a squeeze.", key: null },
  { body: 'What a storm. We needed the rain though. The tomatoes have perked right up.', key: null },
  { body: "Landlord here. Someone will be in the flat on Wednesday to fix the boiler. Expect them around ten. The water will be off for an hour.", key: 'on Wednesday to fix the boiler' },
  { body: 'I spoke to your brother. He sounds well. If you get a minute, he would love a call.', key: 'love a call' },
  { body: 'The gym changes hands in January. Your membership carries over. Nothing changes for you and the price stays put.', key: null },
  { body: "It's me again. Did the parcel turn up? The tracking says delivered but I know what they're like.", key: 'Did the parcel turn up' },
  { body: 'Lovely to meet you at the support group. A few of us have lunch on the first Tuesday. You should come along. It is very relaxed.', key: 'You should come along' },
  { body: 'Your refund went through today. It can take five days to show. Sorry again for the mix-up.', key: null },
  { body: "The training session starts at nine, not ten as I said before. Same room. Coffee will be there.", key: 'nine, not ten' },
  { body: "I've attached the lease. Have a read and sign page four. The agent wants it back this week.", key: 'sign page four' },
  { body: "Mum told me about your fall. I am so sorry. I'm thinking of you, and I hope the arm mends fast.", key: null },
  { body: "Quick favour. My screen reader won't talk to the new bank app. Have you found a way round it? I'm stuck.", key: 'Have you found a way' },
];

// Written last and never used to change anything. The honest measure: if you
// change a pattern because of one of these, write a new set.
export const FRESH: KeyLine[] = [
  { body: 'Hello from sunny Leeds. The twins have started walking. We would be so happy to see you at the christening on the 9th. Bring nothing but yourself.', key: 'christening on the 9th' },
  { body: 'Following our call, I have closed the ticket. If the sound drops out again, reopen it from the same link. Take care.', key: null },
  { body: "Right, the budget. I put in forty and Sam put in forty. That leaves you. Cash is fine.", key: 'That leaves you' },
  { body: 'Your taxi is booked for 6:30 am. The driver will text when outside. Ramp requested as usual.', key: '6:30 am' },
  { body: "Are we still on for tonight? I've got the tickets. Meet by the fountain.", key: 'still on for tonight' },
  { body: "I read your story twice. The ending got me. You have a real gift for dialogue.", key: null },
  { body: 'The lift in your building is out of order. Engineers are on site. We expect it back by 5pm.', key: 'out of order' },
  { body: "Hiya. I can't find the form you sent. Can it be resent as plain text? PDFs give me grief.", key: 'resent as plain text' },
  { body: 'The council has changed the bins again. Recycling goes out on Thursday now. Garden waste stays the same.', key: 'Thursday' },
  { body: "We haven't decided on a venue. Which do you prefer, the hall or the pub? Either works for me.", key: 'Which do you prefer' },
  { body: "Dad's operation went well. He is sleeping now. Visiting is from two. He was asking for you.", key: "operation went well" },
  { body: 'Thank you for your donation. It pays for a week of guide dog training. You are a star.', key: null },
  { body: 'Your essay is nearly there. Cut the second paragraph. Then submit it through the portal by Monday.', key: 'by Monday' },
  { body: "Jo can't do Friday any more. She suggested Saturday morning. I said I'd ask you.", key: 'Friday' },
  { body: 'The password on the shared folder is different now. Ring the office and they will read it out to you.', key: 'Ring the office' },
  { body: 'Off to the seaside with the grandchildren. Phone will be off. Back Sunday with sand in everything.', key: null },
];
